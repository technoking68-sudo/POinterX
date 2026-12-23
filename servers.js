const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
// 2MB buffer — 6 equipped detail skins (har ek 256KB tak) ek hi
// setGunSkins/joinMatch payload me aa sakti hain (default 1MB kam padta).
const io = new Server(server, { maxHttpBufferSize: 2 * 1024 * 1024 });

app.use(express.static(__dirname));

const players = {};
let matchTimeLeft = 600; // 10 minutes in seconds

// 🔪🪓 SLOT 3 MELEE (PXK1 S6 KNIFE / PXT1 TOMAHAWK) — client apni
// equipped melee {id, code} bhejta hai, server validate karke save +
// broadcast karta hai taake doosre players ko uske haath me wahi model
// dikhe. Held id dono ke liye 'knife' hai (parkour me bhi yahi).
// PXK1: har voxel 5 chars base36: x2 (0-39), y1 (0-19), z1 (0-9), colour1.
// PXT1: workspace 40x48x12, har voxel 6 chars: x2, y2, z1, colour1.
// Return: {id, code} valid custom, null = default/unequip (valid),
// undefined = invalid data (ignore karo, purani knife na hatao).
function validateCustomKnife(data) {
    if (!data || typeof data !== 'object') return undefined;
    if (!data.code || data.id === 'default') return null;
    if (typeof data.code !== 'string' || data.code.length > 80000) return undefined;
    const parts = data.code.split('|');
    if (parts.length !== 4 || (parts[0] !== 'PXK1' && parts[0] !== 'PXT1')) return undefined;
    const isTomahawk = parts[0] === 'PXT1';
    const name = parts[1].trim();
    if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) return undefined;
    const palette = parts[2] ? parts[2].split(',') : [];
    if (!palette.length || palette.length > 36) return undefined;
    for (const hex of palette) {
        if (!/^[0-9a-fA-F]{6}$/.test(hex)) return undefined;
    }
    const vox = parts[3];
    const voxLen = isTomahawk ? 6 : 5;
    if (!vox || vox.length % voxLen !== 0) return undefined;
    const count = vox.length / voxLen;
    if (count < 1 || count > (isTomahawk ? 12000 : 8000)) return undefined;
    if (!/^[0-9a-zA-Z]+$/.test(vox)) return undefined;
    for (let i = 0; i < count; i++) {
        const v = vox.slice(i * voxLen, i * voxLen + voxLen);
        const x = parseInt(v.slice(0, 2), 36);
        const y = isTomahawk ? parseInt(v.slice(2, 4), 36) : parseInt(v[2], 36);
        const z = parseInt(v[isTomahawk ? 4 : 3], 36);
        const c = parseInt(v[isTomahawk ? 5 : 4], 36);
        if (isTomahawk) {
            if (!(x >= 0 && x <= 39 && y >= 0 && y <= 47 && z >= 0 && z <= 11)) return undefined;
        } else if (!(x >= 0 && x <= 39 && y >= 0 && y <= 19 && z >= 0 && z <= 9)) return undefined;
        if (!(c >= 0 && c < palette.length)) return undefined;
    }
    const id = (typeof data.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(data.id)) ? data.id : 'custom';
    return { id, code: data.code };
}

// 🔫 CUSTOM BLOCK GUNS (PXB1) — client apni equipped custom guns
// {ar9:{id,code}, vita:{...}, pistol:{...}, revolver:{...}} bhejta hai,
// server validate karke save + broadcast karta hai taake doosre players
// ko uske haath me wahi voxel gun dikhe.
// Format: PXB1|<gunId>|<name>|<palette hex csv, no #>|<voxels>, har voxel
// 5 chars base36: x 2 chars, y 1, z 1, colourIdx 1. Workspaces editor
// GUN BUILDER wale: AR9 48x24x12, VITA 52x24x12, Pistol 28x20x10,
// Revolver 32x20x10 (stock left, barrel right).
// Return: {gunId:{id,code},...} sirf valid equipped types (khaali {} =
// sab default, valid), undefined = poora data galat (ignore karo).
const CUSTOM_GUN_WORKSPACES = {
    ar9: { w: 48, h: 24, d: 12 },
    vita: { w: 52, h: 24, d: 12 },
    pistol: { w: 28, h: 20, d: 10 },
    revolver: { w: 32, h: 20, d: 10 },
    shotgun: { w: 50, h: 22, d: 12 }
};
function validateCustomGunEntry(gunId, data) {
    // Return {id,code} valid, null = default/unequip, undefined = invalid.
    if (!data || typeof data !== 'object') return undefined;
    if (!data.code || data.id === 'default') return null;
    if (typeof data.code !== 'string' || data.code.length > 98304) return undefined;
    const parts = data.code.split('|');
    if (parts.length !== 5 || parts[0] !== 'PXB1' || parts[1] !== gunId) return undefined;
    const ws = CUSTOM_GUN_WORKSPACES[gunId];
    if (!ws) return undefined;
    const name = parts[2].trim();
    if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) return undefined;
    const palette = parts[3] ? parts[3].split(',') : [];
    if (!palette.length || palette.length > 36) return undefined;
    for (const hex of palette) {
        if (!/^[0-9a-fA-F]{6}$/.test(hex)) return undefined;
    }
    const vox = parts[4];
    if (!vox || vox.length % 5 !== 0) return undefined;
    const count = vox.length / 5;
    if (count < 1 || count > 12000) return undefined;
    if (!/^[0-9a-zA-Z]+$/.test(vox)) return undefined;
    for (let i = 0; i < count; i++) {
        const v = vox.slice(i * 5, i * 5 + 5);
        const x = parseInt(v.slice(0, 2), 36);
        const y = parseInt(v[2], 36);
        const z = parseInt(v[3], 36);
        const c = parseInt(v[4], 36);
        if (!(x >= 0 && x < ws.w && y >= 0 && y < ws.h && z >= 0 && z < ws.d)) return undefined;
        if (!(c >= 0 && c < palette.length)) return undefined;
    }
    const id = (typeof data.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(data.id)) ? data.id : 'custom';
    return { id, code: data.code };
}
function validateCustomGuns(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
    const out = {};
    let sawAny = false, sawInvalid = false;
    Object.keys(CUSTOM_GUN_WORKSPACES).forEach((gunId) => {
        if (!(gunId in data)) return;
        sawAny = true;
        const entry = validateCustomGunEntry(gunId, data[gunId]);
        if (entry === undefined) { sawInvalid = true; return; }
        if (entry) out[gunId] = entry;
    });
    // Koi jaani-pehchani type hi nahi bheji, ya sab entries galat —
    // ignore karo, purani guns na hatao.
    if (!sawAny) return undefined;
    if (sawInvalid && Object.keys(out).length === 0 && Object.keys(data).some((k) => CUSTOM_GUN_WORKSPACES[k] && data[k] && data[k].code)) return undefined;
    return out;
}


// 🎨 GUN SKINS (PXGS) — client apni equipped gun skins
// {ak17:{id,code}|null, sniper:..., space12:..., glock17:...,
// 0x9p:..., s6:...} bhejta hai, server validate karke save +
// broadcast karta hai. Format: PXGS|<weaponId>|<name>|<palette csv>|
// <voxels 5-char PXB1-style>[|FT1<faceTex w*h chars>]
// [|<detailPalette csv max62>|<detailEntries 21-char each>][|extra...]
// Detail entry: x2+y1+z1+face1 base36 (face 0=+x 1=-x 2=+y 3=-y
// 4=+z 5=-z) + 16 sub-pixel chars ('.' ya base62 idx detailPalette me).
// Valid FT1 + detail segments preserve hote hain (broadcast me waisi
// ki waisi skin doosre players tak jati hai); extra/unknown ya galat
// optional segment gracefully gira diya jata hai, base skin chalti
// hai. Code size cap 256KB. Return: {weaponId:{id,code}|null,...}
// sirf bheje hue weapons, undefined = galat data (purani skins na hatao).
const GUN_SKIN_WORKSPACES = {
    ak17: { w: 48, h: 24, d: 12 },
    sniper: { w: 52, h: 24, d: 12 },
    space12: { w: 50, h: 22, d: 12 },
    glock17: { w: 28, h: 20, d: 10 },
    '0x9p': { w: 32, h: 20, d: 10 },
    s6: { w: 40, h: 20, d: 10 }
};
const PXGS_B62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
// Editor detail pair validate: palette csv max 62 hex, entries
// 21-char fixed (x2 y1 z1 face1 base36 + 16 sub-pixels '.'/base62).
function validatePXGSDetail(paletteSeg, entriesSeg, ws) {
    if (!/^[0-9a-fA-F]{6}(,[0-9a-fA-F]{6}){0,61}$/.test(paletteSeg)) return false;
    const detailPaletteLen = paletteSeg.split(',').length;
    if (!entriesSeg.length || entriesSeg.length % 21 !== 0) return false;
    const count = entriesSeg.length / 21;
    if (count > 16384) return false;
    for (let i = 0; i < count; i++) {
        const e = entriesSeg.slice(i * 21, i * 21 + 21);
        if (!/^[0-9a-zA-Z]{5}[0-9a-zA-Z.]{16}$/.test(e)) return false;
        const x = parseInt(e.slice(0, 2), 36);
        const y = parseInt(e[2], 36);
        const z = parseInt(e[3], 36);
        const face = parseInt(e[4], 36);
        if (!(x >= 0 && x < ws.w && y >= 0 && y < ws.h && z >= 0 && z < ws.d)) return false;
        if (!(face >= 0 && face <= 5)) return false;
        for (let q = 0; q < 16; q++) {
            const ch = e[5 + q];
            if (ch !== '.' && PXGS_B62.indexOf(ch) >= detailPaletteLen) return false;
        }
    }
    return true;
}
function validateGunSkinEntry(weaponId, data) {
    if (data === null) return null;
    if (!data || typeof data !== 'object') return undefined;
    if (!data.code) return null;
    if (typeof data.code !== 'string' || data.code.length > 262144) return undefined;
    const parts = data.code.split('|');
    if (parts.length < 5 || parts[0] !== 'PXGS' || parts[1] !== weaponId) return undefined;
    const ws = GUN_SKIN_WORKSPACES[weaponId];
    if (!ws) return undefined;
    const name = parts[2].trim();
    if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) return undefined;
    const palette = parts[3] ? parts[3].split(',') : [];
    if (!palette.length || palette.length > 36) return undefined;
    for (const hex of palette) {
        if (!/^[0-9a-fA-F]{6}$/.test(hex)) return undefined;
    }
    const vox = parts[4];
    if (!vox || vox.length % 5 !== 0) return undefined;
    const count = vox.length / 5;
    if (count < 1 || count > 12000) return undefined;
    if (!/^[0-9a-zA-Z]+$/.test(vox)) return undefined;
    for (let i = 0; i < count; i++) {
        const v = vox.slice(i * 5, i * 5 + 5);
        const x = parseInt(v.slice(0, 2), 36);
        const y = parseInt(v[2], 36);
        const z = parseInt(v[3], 36);
        const c = parseInt(v[4], 36);
        if (!(x >= 0 && x < ws.w && y >= 0 && y < ws.h && z >= 0 && z < ws.d)) return undefined;
        if (!(c >= 0 && c < palette.length)) return undefined;
    }
    // Optional segments validate karo (galat ho to poora code reject
    // nahi — segment gira do, base skin chalegi): FT1 face texture
    // aur editor detail pair (detailPalette|detailEntries).
    let code = parts.slice(0, 5).join('|');
    for (let i = 5; i < parts.length; i++) {
        const seg = parts[i] || '';
        if (seg.indexOf('FT1') === 0) {
            const px = seg.slice(3);
            if (px.length === ws.w * ws.h && /^[0-9a-z.]+$/.test(px)) {
                let ok = true;
                for (let j = 0; j < px.length; j++) {
                    if (px[j] !== '.' && parseInt(px[j], 36) >= palette.length) { ok = false; break; }
                }
                if (ok) code += '|' + seg;
            }
        } else if (i + 1 < parts.length && validatePXGSDetail(seg, parts[i + 1] || '', ws)) {
            code += '|' + seg + '|' + parts[i + 1];
            i++; // entries segment bhi preserve ho gaya
        }
        // Baaki extra segments ignore (graceful extended format).
    }
    const id = (typeof data.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(data.id)) ? data.id : 'custom';
    return { id, code };
}
function validateGunSkins(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
    const out = {};
    let sawAny = false;
    for (const weaponId of Object.keys(GUN_SKIN_WORKSPACES)) {
        if (!(weaponId in data)) continue;
        sawAny = true;
        const entry = validateGunSkinEntry(weaponId, data[weaponId]);
        if (entry === undefined) return undefined; // Ek galat — poora reject, purani skins rahen.
        out[weaponId] = entry;
    }
    if (!sawAny) {
        // Khaali {} = unequip all (valid), sirf unknown keys = ignore.
        return Object.keys(data).length === 0 ? {} : undefined;
    }
    return out;
}
function applyGunSkinsToPlayer(socket, validated) {
    const me = players[socket.id];
    if (!me) return;
    if (!me.gunSkins || typeof me.gunSkins !== 'object') me.gunSkins = {};
    if (Object.keys(validated).length === 0) me.gunSkins = {};
    else Object.keys(validated).forEach((wid) => { me.gunSkins[wid] = validated[wid]; });
    try { socket.broadcast.emit('gunSkinsChanged', { id: socket.id, gunSkins: me.gunSkins }); } catch (e) {}
}

// 🚗 DRIVABLE CAR (PXCAR) — client car state bhejta hai
// {active,x,y,z,heading,speed,steer,driver,name,code?}. Code sirf
// spawn par aata hai (PXCAR|<name>|<palette csv>|<voxels 7-char>,
// workspace 96x36x44), baaki updates ~10Hz bina code ke. Server
// validate + save + broadcast (carChanged), late joiner ko
// currentPlayers me car milta hai.
function validatePXCAR(code) {
    if (typeof code !== 'string' || code.length > 262144) return undefined;
    const parts = code.split('|');
    if (parts.length < 4 || parts[0] !== 'PXCAR') return undefined;
    const name = parts[1].trim();
    if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) return undefined;
    const palette = parts[2] ? parts[2].split(',') : [];
    if (!palette.length || palette.length > 36) return undefined;
    for (const hex of palette) {
        if (!/^[0-9a-fA-F]{6}$/.test(hex)) return undefined;
    }
    const vox = parts[3];
    if (!vox || vox.length % 7 !== 0) return undefined;
    const count = vox.length / 7;
    if (count < 1 || count > 30000) return undefined;
    if (!/^[0-9a-zA-Z]+$/.test(vox)) return undefined;
    for (let i = 0; i < count; i++) {
        const v = vox.slice(i * 7, i * 7 + 7);
        const x = parseInt(v.slice(0, 2), 36);
        const y = parseInt(v.slice(2, 4), 36);
        const z = parseInt(v.slice(4, 6), 36);
        const c = parseInt(v[6], 36);
        if (!(x >= 0 && x < 96 && y >= 0 && y < 36 && z >= 0 && z < 44)) return undefined;
        if (!(c >= 0 && c < palette.length)) return undefined;
    }
    return parts.slice(0, 4).join('|');
}
function clearPlayerCar(socket, broadcast) {
    const me = players[socket.id];
    if (!me || !me.car) return;
    me.car = null;
    if (broadcast !== false) {
        try { socket.broadcast.emit('carChanged', { id: socket.id, car: null }); } catch (e) {}
    }
}

// 🌍🚗 WORLDX SHARED BMW M3 — server-authoritative parked car.
// Spawn (0,0) ke paas park rehti hai; WorldX ka koi bhi player paas
// ja kar E dabaye to server EK driver grant karta hai. Exit/death/
// lobby/disconnect par driver release, car wahi park rehti hai agle
// player ke liye. WorldX khali / timer reset / match end par home.
const WORLD_CAR_HOME = { x: 8, y: 0, z: 6, heading: Math.PI / 2 };
const worldCar = {
    active: true, mapId: 'worldx', name: 'BMW M3', modelId: 'bmw_m3',
    x: WORLD_CAR_HOME.x, y: WORLD_CAR_HOME.y, z: WORLD_CAR_HOME.z,
    heading: WORLD_CAR_HOME.heading, speed: 0, steer: 0,
    driverId: null, driverName: '',
    skinId: 'default_blue', skinCode: null // 🎨 Driver ka model/skin (parked = blue M3)
};
const CAR_MODELS = { bmw_m3: 'BMW M3', bmw_m4: 'BMW M4', bmw_m5: 'BMW M5' };
let _lastWorldCarSkinKey = 'bmw_m3:default_blue:0';
let lastWorldCarAt = 0;
function worldCarPayload(reset, includeSkinCode) {
    const out = Object.assign({}, worldCar);
    // 🎨 Skin code bara hai (DEV ~91KB) — sirf change/late-join par bhejo,
    // 10Hz driving updates me sirf skinId jata hai.
    if (!includeSkinCode) delete out.skinCode;
    if (reset) out.reset = true;
    return out;
}
function validateCarSkin(data) {
    // {id, code, modelId, name} — selected BMW model + appearance.
    // DEV/default sirf M3; M4/M5 ke liye model PXCAR code lazmi.
    if (data === null || data === undefined) return { id: 'default_blue', code: null, modelId: 'bmw_m3', name: 'BMW M3' };
    if (typeof data !== 'object') return undefined;
    const id = String(data.id || '').replace(/[^a-z0-9_-]/gi, '').substring(0, 40);
    if (!id) return undefined;
    let modelId = String(data.modelId || '').replace(/[^a-z0-9_-]/gi, '').substring(0, 40);
    if (!CAR_MODELS[modelId]) modelId = (id === 'bmw_m4' || id === 'bmw_m5') ? id : 'bmw_m3';
    const name = CAR_MODELS[modelId];
    if (modelId === 'bmw_m3' && id === 'default_blue') return { id, code: null, modelId, name };
    const code = validatePXCAR(data.code);
    if (code === undefined || !code) return undefined;
    // Code ka naam selected model/DEV se match kare (galat model reject).
    const codeName = String(code.split('|')[1] || '');
    if (modelId !== 'bmw_m3' && codeName !== name) return undefined;
    if (modelId === 'bmw_m3' && id === 'dev' && codeName !== 'DEV') return undefined;
    return { id: modelId === 'bmw_m3' ? id : modelId, code, modelId, name };
}
function applyCarSkin(socket, data) {
    const me = players[socket.id];
    if (!me) return false;
    const sk = validateCarSkin(data);
    if (sk === undefined) return false; // Galat skin — purani rahe.
    me.carSkin = sk;
    // 🌍 Shared BMW chala raha hai to wahan bhi foran skin badlo.
    if (worldCar.driverId === socket.id) {
        worldCar.skinId = sk.id; worldCar.skinCode = sk.code;
        worldCar.modelId = sk.modelId; worldCar.name = sk.name;
        broadcastWorldCar(null, false, true);
    }
    return true;
}
function isWorldCarAudience(pl) {
    return !!pl && ((pl.inGame === true && !pl.spectating && pl.mapId === 'worldx') ||
        (pl.spectating === true && pl.spectateMapId === 'worldx'));
}
function broadcastWorldCar(exceptId, reset, forceSkinCode) {
    const skinKey = worldCar.modelId + ':' + worldCar.skinId + ':' + (worldCar.skinCode ? worldCar.skinCode.length : 0);
    const includeCode = !!forceSkinCode || skinKey !== _lastWorldCarSkinKey;
    _lastWorldCarSkinKey = skinKey;
    Object.keys(players).forEach((pid) => {
        if (pid === exceptId) return;
        if (!isWorldCarAudience(players[pid])) return;
        try { io.to(pid).emit('worldCarChanged', { car: worldCarPayload(reset, includeCode) }); } catch (e) {}
    });
}
function sendWorldCarTo(socket) {
    try { socket.emit('worldCarChanged', { car: worldCarPayload(false, true) }); } catch (e) {}
}
function worldxPlayerCount() {
    return Object.keys(players).filter((id) => {
        const pl = players[id];
        return pl && pl.inGame === true && !pl.spectating && pl.mapId === 'worldx';
    }).length;
}
function resetWorldCar() {
    const displaced = worldCar.driverId !== null || worldCar.skinId !== 'default_blue' || worldCar.modelId !== 'bmw_m3' ||
        worldCar.x !== WORLD_CAR_HOME.x || worldCar.z !== WORLD_CAR_HOME.z ||
        worldCar.y !== WORLD_CAR_HOME.y || worldCar.heading !== WORLD_CAR_HOME.heading;
    worldCar.x = WORLD_CAR_HOME.x; worldCar.y = WORLD_CAR_HOME.y;
    worldCar.z = WORLD_CAR_HOME.z; worldCar.heading = WORLD_CAR_HOME.heading;
    worldCar.speed = 0; worldCar.steer = 0;
    worldCar.driverId = null; worldCar.driverName = '';
    worldCar.skinId = 'default_blue'; worldCar.skinCode = null; worldCar.modelId = 'bmw_m3'; worldCar.name = 'BMW M3'; // 🎨 Parked = blue M3
    if (displaced) broadcastWorldCar(null, true);
    return displaced;
}
function maybeResetWorldCarIfEmpty() {
    if (worldxPlayerCount() === 0) resetWorldCar();
}
function _worldCarNum(v, lo, hi) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : null;
}
function applyWorldCarPos(data) {
    if (!data || typeof data !== 'object') return false;
    const x = _worldCarNum(data.x, -246, 246), y = _worldCarNum(data.y, -5, 50), z = _worldCarNum(data.z, -246, 246);
    const heading = _worldCarNum(data.heading, -100, 100);
    if (x === null || y === null || z === null || heading === null) return false;
    worldCar.x = x; worldCar.y = y; worldCar.z = z; worldCar.heading = heading;
    const speed = _worldCarNum(data.speed, -15, 45), steer = _worldCarNum(data.steer, -1, 1);
    worldCar.speed = speed === null ? 0 : speed;
    worldCar.steer = steer === null ? 0 : steer;
    return true;
}
function releaseWorldCar(driverId, finalState) {
    if (!driverId || worldCar.driverId !== driverId) return false;
    if (finalState) applyWorldCarPos(finalState);
    worldCar.driverId = null; worldCar.driverName = '';
    worldCar.speed = 0; worldCar.steer = 0;
    worldCar.skinId = 'default_blue'; worldCar.skinCode = null; worldCar.modelId = 'bmw_m3'; worldCar.name = 'BMW M3'; // 🎨 Parked = blue M3
    broadcastWorldCar(null, false);
    return true;
}

// 🪽 ITEMS (cosmetics PXI1) — client apne equipped items
// {wings:{id,code}|null, horns:..., halo:...} bhejta hai, server slot
// ke hisab se type validate karke save + broadcast karta hai taake
// doosre players ko uske character par wings/horns/halo dikhein.
// Format: PXI1|<itemId>|<name>|<palette hex csv, no #>|<voxels>, har
// voxel 6 chars base36: x 2 chars, y 2 chars, z 1, colourIdx 1.
// Workspaces editor ITEMS BUILDER wale: wings 48x36x8, horns
// 24x16x12, halo 24x24x6. Wings slot me sirf angel/devil wings,
// horns slot me sirf devil_horns, halo slot me sirf angel_halo.
// Return: {slot:{id,code}|null,...} sirf bheje hue slots (null =
// unequip, valid), undefined = galat data (ignore karo, purane items
// na hatao — ek slot bhi galat ho to poora data reject).
const ITEM_WORKSPACES = {
    angel_wings: { w: 48, h: 36, d: 8 },
    devil_wings: { w: 48, h: 36, d: 8 },
    devil_horns: { w: 24, h: 16, d: 12 },
    angel_halo: { w: 24, h: 24, d: 6 }
};
const ITEM_SLOT_TYPES = { wings: ['angel_wings', 'devil_wings'], horns: ['devil_horns'], halo: ['angel_halo'] };
function validateItemEntry(slot, data) {
    // Return {id,code} valid, null = unequip, undefined = invalid.
    if (data === null) return null;
    if (!data || typeof data !== 'object') return undefined;
    if (!data.code) return null;
    if (typeof data.code !== 'string' || data.code.length > 98304) return undefined; // 96KB cap.
    const parts = data.code.split('|');
    if (parts.length !== 5 || parts[0] !== 'PXI1') return undefined;
    const itemId = parts[1];
    if (!ITEM_SLOT_TYPES[slot] || ITEM_SLOT_TYPES[slot].indexOf(itemId) === -1) return undefined;
    const ws = ITEM_WORKSPACES[itemId];
    const name = parts[2].trim();
    if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) return undefined;
    const palette = parts[3] ? parts[3].split(',') : [];
    if (!palette.length || palette.length > 36) return undefined;
    for (const hex of palette) {
        if (!/^[0-9a-fA-F]{6}$/.test(hex)) return undefined;
    }
    const vox = parts[4];
    if (!vox || vox.length % 6 !== 0) return undefined;
    const count = vox.length / 6;
    if (count < 1 || count > 12000) return undefined;
    if (!/^[0-9a-zA-Z]+$/.test(vox)) return undefined;
    for (let i = 0; i < count; i++) {
        const v = vox.slice(i * 6, i * 6 + 6);
        const x = parseInt(v.slice(0, 2), 36);
        const y = parseInt(v.slice(2, 4), 36);
        const z = parseInt(v[4], 36);
        const c = parseInt(v[5], 36);
        if (!(x >= 0 && x < ws.w && y >= 0 && y < ws.h && z >= 0 && z < ws.d)) return undefined;
        if (!(c >= 0 && c < palette.length)) return undefined;
    }
    const id = (typeof data.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(data.id)) ? data.id : 'custom';
    return { id, code: data.code };
}
function validateItems(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
    const out = {};
    let sawAny = false;
    for (const slot of Object.keys(ITEM_SLOT_TYPES)) {
        if (!(slot in data)) continue;
        sawAny = true;
        const entry = validateItemEntry(slot, data[slot]);
        if (entry === undefined) return undefined; // Ek slot galat — poora reject.
        out[slot] = entry;
    }
    if (!sawAny) return undefined; // Koi jaana-pehchana slot hi nahi bheja.
    return out;
}
// Validated items player par lagao (bheje hue slots merge, baaki waisay)
// + broadcast. Shared lobby me ho to side characters bhi update karo.
function applyItemsToPlayer(socket, validated) {
    const me = players[socket.id];
    if (!me) return;
    if (!me.items || typeof me.items !== 'object') me.items = { wings: null, horns: null, halo: null };
    Object.keys(validated).forEach((slot) => { me.items[slot] = validated[slot]; });
    try { socket.broadcast.emit('itemsChanged', { id: socket.id, items: me.items }); } catch (e) {}
    try {
        const hostKey = me.lobbyWith || me.regKey;
        if (hostKey && lobbyGroupKeys(hostKey).length > 1) sendLobbyUpdate(hostKey);
    } catch (e) {}
}

// 👤 CUSTOM CHARACTERS (PXC1) + CUSTOM SKINS (PX2/PX1) — client apna
// equipped character/skin {characterId, characterCode, skinId,
// skinCode} bhejta hai, server validate karke save + broadcast karta
// hai taake doosre players ko wahi voxel body / skin dikhe.
// PXC1: PXC1|<name>|<palette hex csv, no #>|<voxels>, har voxel 5 chars
// base36: x 2 chars (0-15), y 1 (0-31), z 1 (0-7), colourIdx 1.
// PX2: PX2|<palette hex concat>|<72 segments> — exact Minecraft dims.
// Order: base [head,body,armL,armR,legL,legR] front6, back6, left6,
// right6, top6, bottom6, phir outer [hat,jacket,sleeveL,sleeveR,
// pantsL,pantsR] waisa hi 36. Segment lambaiyan neeche PX2_SEGMENT_
// LENGTHS me hain (head/hat 64, body/jacket front/back 96, side 48,
// top/bottom 32, limbs 48, limb top/bottom 16), chars base62 index
// ya '~' (transparent outer). Cap 8192 chars.
// PX1 purana format hai (6/12/18/36 segments, h10) — ab bhi accept
// hota hai, client use PX2 me convert karke dikhata hai.
// Return: normalized data valid, undefined = galat data (ignore karo,
// purana character/skin na hatao).
const PX1_SEGMENT_LENGTHS = [
    64, 80, 40, 40, 40, 40, // front: head body armL armR legL legR
    64, 80, 40, 40, 40, 40, // back
    64, 40, 40, 40, 40, 40, // side
    64, 80, 40, 40, 40, 40, // outer front
    64, 80, 40, 40, 40, 40, // outer back
    64, 40, 40, 40, 40, 40  // outer side
];
const PX1_B64 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
function validatePX1(code) {
    if (typeof code !== 'string' || !code || code.length > 4096) return false; // 4KB cap.
    const seg = code.split('|');
    if (seg[0] !== 'PX1') return false;
    const counts = [6, 12, 18, 36];
    const partCount = seg.length - 2;
    if (counts.indexOf(partCount) === -1) return false;
    const palHex = seg[1];
    if (!palHex || palHex.length % 6 !== 0 || palHex.length / 6 > 62) return false;
    if (!/^[0-9a-fA-F]+$/.test(palHex)) return false;
    const paletteCount = palHex.length / 6;
    for (let k = 0; k < partCount; k++) {
        const s = seg[2 + k];
        if (s.length !== PX1_SEGMENT_LENGTHS[k]) return false;
        for (let i = 0; i < s.length; i++) {
            if (s[i] === '~') continue;
            const j = PX1_B64.indexOf(s[i]);
            if (j < 0 || j >= paletteCount) return false;
        }
    }
    return true;
}
const PX2_SEGMENT_LENGTHS = [
    64, 96, 48, 48, 48, 48, // base front: head body armL armR legL legR
    64, 96, 48, 48, 48, 48, // base back
    64, 48, 48, 48, 48, 48, // base left
    64, 48, 48, 48, 48, 48, // base right
    64, 32, 16, 16, 16, 16, // base top
    64, 32, 16, 16, 16, 16, // base bottom
    64, 96, 48, 48, 48, 48, // outer front: hat jacket sleeveL sleeveR pantsL pantsR
    64, 96, 48, 48, 48, 48, // outer back
    64, 48, 48, 48, 48, 48, // outer left
    64, 48, 48, 48, 48, 48, // outer right
    64, 32, 16, 16, 16, 16, // outer top
    64, 32, 16, 16, 16, 16  // outer bottom
];
function validatePX2(code) {
    if (typeof code !== 'string' || !code || code.length > 8192) return false; // 8KB cap.
    const seg = code.split('|');
    if (seg[0] !== 'PX2' || seg.length !== 2 + PX2_SEGMENT_LENGTHS.length) return false;
    const palHex = seg[1];
    if (!palHex || palHex.length % 6 !== 0 || palHex.length / 6 > 62) return false;
    if (!/^[0-9a-fA-F]+$/.test(palHex)) return false;
    const paletteCount = palHex.length / 6;
    for (let k = 0; k < PX2_SEGMENT_LENGTHS.length; k++) {
        const s = seg[2 + k];
        if (s.length !== PX2_SEGMENT_LENGTHS[k]) return false;
        for (let i = 0; i < s.length; i++) {
            if (s[i] === '~') continue;
            const j = PX1_B64.indexOf(s[i]);
            if (j < 0 || j >= paletteCount) return false;
        }
    }
    return true;
}
// Skin code PX2 (exact) ya purana PX1 — dono chalte hain.
function validateSkinCode(code) {
    return validatePX2(code) || validatePX1(code);
}
function validatePXC1(code) {
    if (typeof code !== 'string' || !code || code.length > 32768) return false; // 32KB cap.
    const parts = code.split('|');
    if (parts.length !== 4 || parts[0] !== 'PXC1') return false;
    const name = parts[1].trim();
    if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) return false;
    const palette = parts[2] ? parts[2].split(',') : [];
    if (!palette.length || palette.length > 36) return false;
    for (const hex of palette) {
        if (!/^[0-9a-fA-F]{6}$/.test(hex)) return false;
    }
    const vox = parts[3];
    if (!vox || vox.length % 5 !== 0) return false;
    const count = vox.length / 5;
    if (count < 1 || count > 4096) return false;
    if (!/^[0-9a-zA-Z]+$/.test(vox)) return false;
    for (let i = 0; i < count; i++) {
        const v = vox.slice(i * 5, i * 5 + 5);
        const x = parseInt(v.slice(0, 2), 36);
        const y = parseInt(v[2], 36);
        const z = parseInt(v[3], 36);
        const c = parseInt(v[4], 36);
        if (!(x >= 0 && x < 16 && y >= 0 && y < 32 && z >= 0 && z < 8)) return false;
        if (!(c >= 0 && c < palette.length)) return false;
    }
    return true;
}
function validateCharacterData(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
    const okId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
    if (!okId(data.characterId) || !okId(data.skinId)) return undefined;
    let characterCode = null;
    if (data.characterCode !== null && data.characterCode !== undefined && data.characterCode !== '') {
        if (!validatePXC1(data.characterCode)) return undefined;
        characterCode = data.characterCode;
    }
    // Custom character bina code ke render nahi ho sakta — reject.
    if (data.characterId !== 'george' && !characterCode) return undefined;
    // Skin optional hai — skin na ho to GEORGE block body, skin code
    // (PX2 exact ya purana PX1) ho to skin model. Sirf builtin skin id
    // aaye aur code na aaye to id rakho — client builtin code bhar lega.
    let skinCode = null;
    if (data.skinCode !== null && data.skinCode !== undefined && data.skinCode !== '') {
        if (!validateSkinCode(data.skinCode)) return undefined;
        skinCode = data.skinCode;
    }
    return {
        characterId: data.characterId,
        characterCode: characterCode,
        skinId: (skinCode || data.skinId !== 'none') ? data.skinId : 'none',
        skinCode: skinCode
    };
}
function publicCharacterData(me) {
    return {
        characterId: (me && me.characterId) || 'george',
        characterCode: (me && me.characterCode) || null,
        skinId: (me && me.skinId) || 'none',
        skinCode: (me && me.skinCode) || null
    };
}
// Validated character/skin player par lagao + broadcast. Shared lobby
// me ho to side characters bhi update karo. Legacy skin field bhi
// skinCode se sync rakho (purane clients / lobby member skin).
function applyCharacterToPlayer(socket, validated) {
    const me = players[socket.id];
    if (!me) return;
    me.characterId = validated.characterId;
    me.characterCode = validated.characterCode;
    me.skinId = validated.skinId;
    me.skinCode = validated.skinCode;
    me.skin = validated.skinCode;
    try {
        socket.broadcast.emit('characterChanged', {
            id: socket.id,
            character: publicCharacterData(me),
            characterId: me.characterId, characterCode: me.characterCode,
            skinId: me.skinId, skinCode: me.skinCode
        });
    } catch (e) {}
    try {
        const hostKey = me.lobbyWith || me.regKey;
        if (hostKey && lobbyGroupKeys(hostKey).length > 1) sendLobbyUpdate(hostKey);
    } catch (e) {}
}

// 🌍 W.W.P — PERMANENT players list (naam, #ID, PFP, profile).
// Jis ne bhi ek dafa Google se login kiya, wo hamesha list me rahega —
// log out kare ya offline ho, naam nahi jayega. List servers.js ke
// saath wali players.json file me save hoti hai, taake server restart
// par bhi wapis aa jaye. (Render par redeploy se file reset ho jati hai —
// us ke liye database chahiye hota, file sirf localhost ke liye permanent hai.)
const PLAYERS_FILE = path.join(__dirname, 'players.json');
let registeredPlayers = {}; // key -> { key, name, playerId, pfp, email, isGoogle, uid, lastSeen }
// 🗑️ W.W.P se nikale hue players (admin ne nikala) — dobara login tak
// wapas na aayen. Isi socket par dobara profile aaye to ignore; NAYA
// socket (dobara login) ho to wapas aane do. Server restart par clear
// (restart par sab ko dobara login karna hi hota hai).
const removedWWPKeys = new Set();
function loadRegisteredPlayers() {
    try {
        if (fs.existsSync(PLAYERS_FILE)) {
            const raw = fs.readFileSync(PLAYERS_FILE, 'utf8');
            const parsed = JSON.parse(raw || '{}');
            if (parsed && typeof parsed === 'object') registeredPlayers = parsed;
        }
    } catch (e) { registeredPlayers = {}; }
    console.log(`W.W.P: ${Object.keys(registeredPlayers).length} registered players loaded`);
}
function saveRegisteredPlayers() {
    try { fs.writeFileSync(PLAYERS_FILE, JSON.stringify(registeredPlayers, null, 2), 'utf8'); } catch (e) {}
}
loadRegisteredPlayers();
// Har player ki stable key — Google player ki uid se (naam/ID badle to bhi
// wahi entry), guest ki playerId se (guest ki koi uid nahi hoti).
function playerRegKey(profile, pid) {
    const uid = String((profile && profile.uid) || '').trim();
    if (uid) {
        const clean = uid.replace(/[^A-Za-z0-9_-]/g, '_').substring(0, 64);
        if (profile && profile.isGoogle) return 'g_' + clean;
        return 'guest_' + clean; // guest ka stable browser UID — alag pehchan.
    }
    return 'id_' + pid; // purana client (uid nahi bhejta) — fallback.
}
function isPlayerOnline(regKey) {
    return Object.keys(players).some((id) => players[id] && players[id].regKey === regKey);
}
function isPlayerInGame(regKey) {
    return Object.keys(players).some((id) => players[id] && players[id].regKey === regKey && players[id].inGame === true);
}
function isPlayerReady(regKey) {
    return Object.keys(players).some((id) => players[id] && players[id].regKey === regKey && players[id].ready === true);
}
// 👤 Gender + DOB validation (server-side) — age 5..120, real date.
function ageFromDobServer(dob) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dob || '').trim());
    if (!m) return -1;
    const y = +m[1], mo = +m[2], d = +m[3];
    const birth = new Date(Date.UTC(y, mo - 1, d));
    if (birth.getUTCFullYear() !== y || birth.getUTCMonth() !== mo - 1 || birth.getUTCDate() !== d) return -1;
    const t = new Date();
    let age = t.getUTCFullYear() - y;
    const md = (t.getUTCMonth() + 1) * 100 + t.getUTCDate();
    if (md < mo * 100 + d) age--;
    return age;
}
function validatePersonalProfileServer(gender, dob) {
    const g = String(gender || '').trim();
    const d = String(dob || '').trim();
    if (g !== 'Male' && g !== 'Female' && g !== 'Other') return null;
    const age = ageFromDobServer(d);
    if (age < 5 || age > 120) return null;
    return { gender: g, dob: d, age: age };
}
// 🌍 Players list — aam players ko sirf naam/#ID/pfp/status. Gmail,
// location, gender, age SIRF admin ko (W.W.P). DOB kisi ko broadcast
// nahi hoti (admin ko bhi sirf Age dikhti hai).
function publicPlayerList(includeAdminFields) {
    return Object.keys(registeredPlayers).map((k) => {
        const p = registeredPlayers[k] || {};
        const row = {
            key: k,
            socketId: '',
            name: p.name || 'Player',
            playerId: p.playerId || '??????',
            pfp: p.pfp || '',
            isGoogle: !!p.isGoogle,
            online: isPlayerOnline(k),
            lastSeen: p.lastSeen || 0,
            status: p.status || 'active' // 👑 Admin: active | banned | disabled
        };
        if (includeAdminFields) {
            row.email = p.email || ''; // 📧 Gmail — admin W.W.P only.
            row.loc = p.loc || null; // 📍 Location city/region/country — admin only.
            row.gender = p.gender || '';
            const age = p.dob ? ageFromDobServer(p.dob) : -1;
            row.age = age >= 0 ? age : null;
        }
        return row;
    });
}
function broadcastPlayersList() {
    try {
        const sockets = io.sockets && io.sockets.sockets;
        if (sockets && typeof sockets.forEach === 'function' && sockets.size > 0) {
            const publicList = publicPlayerList(false);
            let adminList = null;
            sockets.forEach((sock) => {
                if (isAdminSocket(sock)) {
                    if (!adminList) adminList = publicPlayerList(true);
                    sock.emit('playersList', adminList);
                } else {
                    sock.emit('playersList', publicList);
                }
            });
            return;
        }
    } catch (e) {}
    io.emit('playersList', publicPlayerList(false));
}

// 👑 ADMIN (sirf technowarrior924@gmail.com) — W.W.P se Ban/Disable/Gift.
// Admin ki pehchan uske Google email se (client setPlayerProfile me bhejta hai).
const ADMIN_EMAIL = 'technowarrior924@gmail.com';
function isAdminSocket(socket) {
    const p = players[socket.id];
    return !!(p && p.email && String(p.email).trim().toLowerCase() === ADMIN_EMAIL);
}
function findSocketIdByRegKey(regKey) {
    return Object.keys(players).find((id) => players[id] && players[id].regKey === regKey) || null;
}
function kickPlayerSocket(regKey, eventName) {
    const sid = findSocketIdByRegKey(regKey);
    if (!sid) return false;
    try { io.to(sid).emit(eventName, {}); } catch (e) {}
    try {
        const s = io.sockets && io.sockets.sockets ? io.sockets.sockets.get(sid) : null;
        if (s && typeof s.disconnect === 'function') s.disconnect(true);
    } catch (e) {}
    return true;
}
function deliverGiftToPlayer(regKey, gift) {
    // Online ho to foran bhejo, offline ho to pending me save karo
    // (agli login par mil jayega).
    const sid = findSocketIdByRegKey(regKey);
    if (sid) {
        try { io.to(sid).emit('giftReceived', gift); } catch (e) {}
        return 'online';
    }
    const entry = registeredPlayers[regKey];
    if (!entry) return 'notfound';
    if (!Array.isArray(entry.pendingGifts)) entry.pendingGifts = [];
    entry.pendingGifts.push(gift);
    saveRegisteredPlayers();
    return 'pending';
}

// 👥 FRIENDS — player apne #ID se friend request bhejta hai (6 digits).
// Requests + friendships friends.json me save hoti hain (server restart par
// bhi rehti hain). Offline player ko request pending rehti hai — login par
// F.Req me dikh jati hai. Accept → dono friends; Decline → request khatam.
const FRIENDS_FILE = path.join(__dirname, 'friends.json');
let friendsData = { requests: [], friendships: {} }; // requests: [{fromKey,toKey,at}], friendships: {regKey:[regKey]}
function loadFriendsData() {
    try {
        if (fs.existsSync(FRIENDS_FILE)) {
            const raw = fs.readFileSync(FRIENDS_FILE, 'utf8');
            const parsed = JSON.parse(raw || '{}');
            if (parsed && typeof parsed === 'object') {
                if (Array.isArray(parsed.requests)) friendsData.requests = parsed.requests;
                if (parsed.friendships && typeof parsed.friendships === 'object') friendsData.friendships = parsed.friendships;
            }
        }
    } catch (e) { friendsData = { requests: [], friendships: {} }; }
    console.log('Friends file: ' + FRIENDS_FILE);
    console.log(`Friends: ${friendsData.requests.length} pending requests, ${Object.keys(friendsData.friendships).length} players with friends loaded`);
}
function saveFriendsData() {
    // ⚠️ Save fail ho to chup mat raho — warna remove sirf memory me hota hai
    // aur server restart par friend wapas aa jata hai (friends.json purani rehti hai).
    try { fs.writeFileSync(FRIENDS_FILE, JSON.stringify(friendsData, null, 2), 'utf8'); return true; }
    catch (e) { console.error('Friends save FAILED (' + FRIENDS_FILE + '): ' + (e && e.message ? e.message : e)); return false; }
}
loadFriendsData();
function findRegKeyByPlayerId(pid) {
    const id = String(pid || '').replace(/[^0-9]/g, '').substring(0, 6);
    if (!/^[0-9]{6}$/.test(id)) return null;
    const k = Object.keys(registeredPlayers).find((key) => registeredPlayers[key] && registeredPlayers[key].playerId === id);
    return k || null;
}
function publicFriendProfile(regKey) {
    const p = registeredPlayers[regKey] || {};
    return { key: regKey, name: p.name || 'Player', playerId: p.playerId || '??????', pfp: p.pfp || '', online: isPlayerOnline(regKey), inGame: isPlayerInGame(regKey), ready: isPlayerReady(regKey) };
}
// 👥 SHARED LOBBY — ek player ki lobby me khade hone wale members.
// players[sid].lobbyWith = host ki regKey (null = apni khud ki lobby).
function publicLobbyMember(regKey) {
    const p = registeredPlayers[regKey] || {};
    const sid = findSocketIdByRegKey(regKey);
    const live = (sid && players[sid]) || {};
    return { key: regKey, name: p.name || 'Player', playerId: p.playerId || '??????', pfp: p.pfp || '', skin: (typeof live.skin === 'string' ? live.skin : ''), gun1: ((live.gun1 === 'vita' || live.gun1 === 'shotgun') ? live.gun1 : 'ar9'), gunSkins: (live.gunSkins && typeof live.gunSkins === 'object' ? live.gunSkins : {}), customGuns: (live.customGuns && typeof live.customGuns === 'object' ? live.customGuns : {}), items: (live.items && typeof live.items === 'object' ? live.items : { wings: null, horns: null, halo: null }), character: publicCharacterData(live), ready: (live.ready === true) };
}
// 👥 Lobby limit — ek lobby me sirf 4 players (host + 3 joiners).
const LOBBY_MAX_PLAYERS = 4;
function lobbyGroupKeys(hostKey) {
    const keys = [hostKey];
    Object.keys(players).forEach((id) => {
        const p = players[id];
        if (p && p.lobbyWith === hostKey && keys.indexOf(p.regKey) === -1) keys.push(p.regKey);
    });
    return keys;
}
function sendLobbyUpdate(hostKey) {
    // Har member ko uski view bhejo — khud ko chhor kar baaki members.
    const keys = lobbyGroupKeys(hostKey);
    const host = registeredPlayers[hostKey] || {};
    keys.forEach((k) => {
        const sid = findSocketIdByRegKey(k);
        if (!sid) return;
        const members = keys.filter((mk) => mk !== k).map(publicLobbyMember).filter((m) => registeredPlayers[m.key]);
        const youReady = !!(players[sid] && players[sid].ready === true);
        try { io.to(sid).emit('lobbyUpdate', { hostKey, hostName: host.name || 'Player', youAreHost: k === hostKey, youReady, members }); } catch (e) {}
    });
}
function sendEmptyLobbyUpdate(regKey) {
    // Tum akeli apni lobby me ho (group khatam).
    const sid = findSocketIdByRegKey(regKey);
    if (!sid) return;
    const youReady = !!(players[sid] && players[sid].ready === true);
    try { io.to(sid).emit('lobbyUpdate', { hostKey: regKey, hostName: (registeredPlayers[regKey] || {}).name || 'Player', youAreHost: true, youReady, members: [] }); } catch (e) {}
}
function leaveLobbyGroup(regKey) {
    // Player apni lobby group se nikal jaye; agar wo host tha to uski
    // lobby dissolve — baaki members apni khali lobby me wapas.
    const sid = findSocketIdByRegKey(regKey);
    const me = sid ? players[sid] : null;
    if (me) me.ready = false; // group se nikla — ready khatam.
    if (me && me.lobbyWith) {
        const hostKey = me.lobbyWith;
        me.lobbyWith = null;
        sendLobbyUpdate(hostKey);
    }
    const hosted = lobbyGroupKeys(regKey).filter((k) => k !== regKey);
    if (hosted.length) {
        hosted.forEach((k) => {
            const s = findSocketIdByRegKey(k);
            if (s && players[s]) { players[s].lobbyWith = null; players[s].ready = false; }
        });
        hosted.forEach((k) => sendEmptyLobbyUpdate(k));
    }
}
function areFriends(a, b) {
    return Array.isArray(friendsData.friendships[a]) && friendsData.friendships[a].indexOf(b) !== -1;
}
function hasPendingRequest(fromKey, toKey) {
    return friendsData.requests.some((r) => r && r.fromKey === fromKey && r.toKey === toKey);
}
function addFriendship(a, b) {
    if (!Array.isArray(friendsData.friendships[a])) friendsData.friendships[a] = [];
    if (!Array.isArray(friendsData.friendships[b])) friendsData.friendships[b] = [];
    if (friendsData.friendships[a].indexOf(b) === -1) friendsData.friendships[a].push(b);
    if (friendsData.friendships[b].indexOf(a) === -1) friendsData.friendships[b].push(a);
}
function removeFriendship(a, b) {
    if (Array.isArray(friendsData.friendships[a])) friendsData.friendships[a] = friendsData.friendships[a].filter((k) => k !== b);
    if (Array.isArray(friendsData.friendships[b])) friendsData.friendships[b] = friendsData.friendships[b].filter((k) => k !== a);
}
function sendFriendsUpdate(regKey) {
    const sid = findSocketIdByRegKey(regKey);
    if (!sid) return;
    const friends = (friendsData.friendships[regKey] || []).map(publicFriendProfile).filter((f) => registeredPlayers[f.key]);
    const requests = friendsData.requests.filter((r) => r && r.toKey === regKey).map((r) => publicFriendProfile(r.fromKey)).filter((f) => registeredPlayers[f.key]);
    try { io.to(sid).emit('friendsUpdate', { friends, requests }); } catch (e) {}
}
function notifyFriendsOf(regKey) {
    // Is player ke friends ko update bhejo (online/offline status ke liye).
    const list = friendsData.friendships[regKey] || [];
    list.forEach((fk) => sendFriendsUpdate(fk));
}

// 🔵🔴 Team me kitne player hain (sirf team map wale, game ke andar).
function teamCount(team) {
    return Object.keys(players).filter((id) => {
        const p = players[id];
        return p && p.teamMap === true && p.team === team && p.inGame === true;
    }).length;
}

// 🏁 MATCH END — timer 0 hote hi 'matchEnded' (clients rewards save
// karen + apne stats bhejen), 1.5s baad leaderboard ('matchResults')
// broadcast + match stats reset (agle match ke liye).
let matchEnding = false;
let matchOverHold = false; // Match khatam — time 00:00 par ruka hai jab tak map khali na ho.
// 🎮 Map me kitne player hain (game ke andar wale)?
function inGameCount() {
    return Object.keys(players).filter((id) => players[id] && players[id].inGame === true).length;
}
// 🖥️ SERVERS — chal rahe matches ki live list (Jimmy): jo map chal raha
// hai, us me kitne bande hain, kitna time rehta hai. Ek hi global match
// timer hai (600s); players ko un ke map ke hisab se group karte hain.
// 👥 Har map me players ki LIMIT 10 hai (Jimmy) — 11th banda join nahi
// kar sakta, JOIN button disable rahega jab tak bande kam na ho jayen.
// 👁 SPECTATE wale is 10 me NAHI gine jate.
const MAP_PLAYER_LIMIT = 10;
function mapPlayerCount(mapId, exceptId) {
    return Object.keys(players).filter((id) => {
        const pl = players[id];
        return id !== exceptId && pl && pl.inGame === true && !pl.spectating && pl.mapId === mapId;
    }).length;
}
function buildServersList() {
    const byMap = {};
    Object.keys(players).forEach((id) => {
        const pl = players[id];
        if (!pl || pl.inGame !== true || !pl.mapId) return;
        if (!byMap[pl.mapId]) {
            byMap[pl.mapId] = {
                mapId: pl.mapId,
                mapName: pl.mapName || pl.mapId,
                category: pl.mapCategory === 'parkour' ? 'parkour' : 'deathmatch',
                players: [],
                playerCount: 0,
                timeLeft: matchTimeLeft,
                status: (matchEnding || matchOverHold) ? 'ending' : 'playing'
            };
        }
        byMap[pl.mapId].players.push({ name: pl.name || 'Player', playerId: pl.playerId || '' });
        byMap[pl.mapId].playerCount = byMap[pl.mapId].players.length;
    });
    // 👁 Spectators — 10 wali limit me nahi gine jate, alag count.
    // Sirf spectator wala map bhi list me rahe (bande nikal jayen to bhi
    // dekhne wala wahi hai, row gayab na ho).
    Object.keys(players).forEach((id) => {
        const pl = players[id];
        if (!pl || !pl.spectating || !pl.spectateMapId) return;
        if (!byMap[pl.spectateMapId]) {
            byMap[pl.spectateMapId] = {
                mapId: pl.spectateMapId,
                mapName: pl.spectateMapName || pl.spectateMapId,
                category: pl.spectateCategory === 'parkour' ? 'parkour' : 'deathmatch',
                players: [],
                playerCount: 0,
                timeLeft: matchTimeLeft,
                status: (matchEnding || matchOverHold) ? 'ending' : 'playing'
            };
        }
        byMap[pl.spectateMapId].spectatorCount = (byMap[pl.spectateMapId].spectatorCount || 0) + 1;
    });
    Object.keys(byMap).forEach((k) => {
        byMap[k].spectatorCount = byMap[k].spectatorCount || 0;
        byMap[k].limit = MAP_PLAYER_LIMIT;
        byMap[k].full = byMap[k].playerCount >= MAP_PLAYER_LIMIT;
    });
    return Object.keys(byMap).map((k) => byMap[k])
        .sort((a, b) => (b.playerCount - a.playerCount) || String(a.mapName).localeCompare(String(b.mapName)));
}
function broadcastServersList() {
    try { io.emit('serversList', buildServersList()); } catch (e) {}
}
// 🌍 WWC — World Wide Chat: sab online players ki chat, aakhri 50
// messages server par rehte hain (naya player khole to history mile).
const wwcHistory = []; // { id, name, playerId, text, time }
let wwcMsgSeq = 0; // 📌 har message ka stable id.
let wwcPinnedMsg = null; // 📌 PINNED message — sab players ko dikhta hai (ek waqt me ek).
function buildMatchLeaderboard() {
    return Object.keys(players)
        .filter((id) => {
            const p = players[id];
            if (!p) return false;
            // Sirf wohi jo match me the: kill/death ki, ya stats bheje.
            // (Lobby me baithe players 0/0 ke saath board me nahi aane chahiye.)
            return (p.matchKills || 0) > 0 || (p.matchDeaths || 0) > 0 || !!p.matchStatsReported;
        })
        .map((id) => {
            const p = players[id];
            const shots = p.matchShots || 0, hits = p.matchHits || 0;
            const reported = !!p.matchStatsReported;
            const coins = (p.matchCoins != null && p.matchCoins > 0)
                ? p.matchCoins
                : ((p.matchKills || 0) * 100 + (p.matchDeaths || 0) * 10);
            return {
                socketId: id,
                name: p.name || 'Player',
                playerId: p.playerId || '??????',
                pfp: p.pfp || '',
                kills: p.matchKills || 0,
                deaths: p.matchDeaths || 0,
                team: p.team || null,
                coins: coins,
                shots: shots,
                hits: hits,
                // Accuracy: sirf tab jab client ne stats bheje (warna '—').
                accuracy: reported ? (shots > 0 ? Math.round((hits / shots) * 100) : 0) : null
            };
        })
        .sort((a, b) => (b.kills - a.kills) || (a.deaths - b.deaths) || String(a.name).localeCompare(String(b.name)));
}
function startMatchEnd() {
    if (matchEnding) return;
    matchEnding = true;
    io.emit('matchEnded');
    setTimeout(() => {
        try { io.emit('matchResults', buildMatchLeaderboard()); } catch (e) {}
        Object.keys(players).forEach((id) => {
            if (players[id]) {
                players[id].matchKills = 0; players[id].matchDeaths = 0;
                players[id].matchShots = 0; players[id].matchHits = 0;
                players[id].matchCoins = 0; players[id].matchStatsReported = false;
                players[id].parkourBestMs = 0;
                players[id].team = null; players[id].teamMap = false;
            }
        });
        // ⏱️ Time 00:00 par atka rahega (GG + panel ke dauran). Jab saare
        // players map chhor dein ge to time 10:00 reset ho kar ruk jayega,
        // aur jab koi join karega tab time dobara chalna shuru hoga.
        matchTimeLeft = 0;
        matchEnding = false;
        matchOverHold = true;
        io.emit('timerUpdate', matchTimeLeft);
        resetWorldCar(); // 🌍 Match end — shared BMW M3 wapis parked spot par.
    }, 1500);
}

// Match Timer Interval
let _serversBroadcastTick = 0;
setInterval(() => {
    // 🖥️ SERVERS list har 2 second sab ko (time countdown live rahe).
    if (++_serversBroadcastTick >= 2) { _serversBroadcastTick = 0; broadcastServersList(); }
    if (matchEnding) return; // match end ho raha hai — timer ruka hai.
    if (inGameCount() === 0) {
        // 🗺️ Map khali hai — time 10:00 reset par ruka rahega. Jab koi
        // player join karega, tab time chalna shuru hoga.
        matchOverHold = false;
        if (matchTimeLeft !== 600) {
            matchTimeLeft = 600;
            io.emit('timerUpdate', matchTimeLeft);
            resetWorldCar(); // 🌍 Timer 600 reset — shared BMW bhi home.
        } else {
            maybeResetWorldCarIfEmpty();
        }
        return;
    }
    maybeResetWorldCarIfEmpty(); // 🌍 WorldX khali (baaki maps chal rahe hon tab bhi) — BMW home.
    if (matchOverHold) return; // 🎉 GG/panel — time 00:00 par atka hai.
    matchTimeLeft--;
    if (matchTimeLeft <= 0) {
        matchTimeLeft = 0;
        io.emit('timerUpdate', matchTimeLeft);
        startMatchEnd();
        return;
    }
    io.emit('timerUpdate', matchTimeLeft);
}, 1000);

io.on('connection', (socket) => {
    console.log(`Player connected: ${socket.id}`);

    players[socket.id] = {
        name: 'Player',
        x: 0,
        y: 1.62,
        z: 0,
        yaw: 0,
        pitch: 0,
        skin: '',
        isMoving: false,
        isCrouching: false,
        isDoingPushups: false, // 💪 Pushups (P) — client se aata hai, baaki players ko dikhta hai.
        emote: '', // 😂 Emotes (dance/laugh) — client se aata hai, baaki players ko dikhta hai.
        ready: false, // ✅ Lobby READY — game start ke liye tayyar (party PLAY ke liye sab ready hone chahiye).
        gun1: 'ar9', // 🎒 Slot 1 gun — 'ar9' ya 'vita' (sniper). Client se aata hai, baaki players ko dikhta hai.
        gun2: 'pistol', // 🎒 Slot 2 gun — 'pistol' ya 'revolver'.
        heldWeapon: 'ar9', // 🖐️ Haath wala weapon — ar9/vita/pistol/revolver/knife, sab ko wahi dikhta hai.
        gunSkins: {}, // 🎨 Equipped gun skins PXGS (weaponId -> {id,code}|null) — doosre players ko skin dikhe.
        carSkin: { id: 'default_blue', code: null, modelId: 'bmw_m3', name: 'BMW M3' }, // 🚗 Selected BMW model + skin.
        car: null, // 🚗 Drivable car state {active,x,y,z,heading,speed,steer,driver,name,code} ya null.
        lastCarAt: 0, // 🚗 carState throttle (~10Hz).
        customKnife: null, // 🔪 Equipped custom block knife {id, code} ya null = default knife.
        customGuns: {}, // 🔫 Equipped custom block guns {gunId:{id,code}} — khaali = sab default.
        items: { wings: null, horns: null, halo: null }, // 🪽 Equipped cosmetics {slot:{id,code}|null} — null = kuch equip nahi.
        characterId: 'george', // 👤 GEORGE block character (sab ke liye default).
        characterCode: null, // 👤 GEORGE ka PXC1 code client bhejta hai.
        skinId: 'none', // 🎨 Koi skin nahi.
        skinCode: null, // 🎨 Skin code none.
        // 🆔 Player ID (# + 5 chars, letters + numbers) + 🌍 W.W.P profile.
        playerId: '', // setPlayerProfile se aata hai (client ki per-account ID).
        pfp: '', // profile picture (data URL ya Google photoURL).
        email: '', // Google email (Google login par), guest par ''.
        isGoogle: false,
        regKey: '', // 🌍 W.W.P permanent registry ki key (setPlayerProfile se).
        health: 100,
        isDead: false,
        kills: 0,
        deaths: 0,
        // 🏁 Is match ke stats (results panel ke liye) — match end par reset.
        matchKills: 0,
        matchDeaths: 0,
        matchShots: 0, // client bhejta hai (accuracy ke liye)
        matchHits: 0, // client bhejta hai (accuracy ke liye)
        matchCoins: 0, // client bhejta hai (is match ke coins)
        matchStatsReported: false, // client ne match end par stats bheje?
        team: null, // 🔵🔴 'blue' / 'red' — team map par server deta hai (5v5).
        teamMap: false, // team map (blue/red squares wala) khel raha hai?
        parkour: false, // 🏃 parkour map — damage 0, koi kisi ko nahi maar sakta.
        parkourBestMs: 0, // 🏆 Parkour best finish time (ms) — Tab panel ke liye.
        mapId: '', // 🖥️ SERVERS list — is waqt kis map me hai (joinMatch se).
        mapName: '',
        mapCategory: '', // 'parkour' | 'deathmatch'
        spectating: false, // 👁 SPECTATE — sirf dekh raha hai, 10 me nahi gina jata.
        spectateMapId: '',
        spectateMapName: '',
        spectateCategory: '',
        lastWwcAt: 0, // 🌍 WWC rate limit.
        lastWwcPinAt: 0 // 📌 WWC pin/unpin rate limit.
    };

    // 🎨 Car skin code bara hai — currentPlayers me sirf id (code worldCar/personal car se milta hai).
    const _pubPlayers = {};
    Object.keys(players).forEach((pid) => {
        const _p = Object.assign({}, players[pid]);
        if (_p.carSkin) _p.carSkin = { id: _p.carSkin.id, code: null, modelId: _p.carSkin.modelId || 'bmw_m3', name: _p.carSkin.name || 'BMW M3' };
        _pubPlayers[pid] = _p;
    });
    socket.emit('currentPlayers', _pubPlayers);
    socket.emit('playersList', publicPlayerList());
    socket.emit('timerUpdate', matchTimeLeft);
    socket.emit('serversList', buildServersList());
    socket.emit('wwcHistory', wwcHistory);
    socket.emit('wwcPinned', wwcPinnedMsg); // 📌 pinned sab ko, naye player ko bhi.

    socket.on('setPlayerName', (playerName) => {
        if (players[socket.id]) {
            players[socket.id].name = playerName || 'Player';
            const _np = Object.assign({}, players[socket.id]);
            if (_np.carSkin) _np.carSkin = { id: _np.carSkin.id, code: null, modelId: _np.carSkin.modelId || 'bmw_m3', name: _np.carSkin.name || 'BMW M3' };
            socket.broadcast.emit('newPlayer', { id: socket.id, player: _np });
            // 🪽 newPlayer ke BAAD items bhi dobara bhejo — joinMatch wala
            // broadcast remote mesh banne se pehle gir sakta tha.
            try {
                const _it = players[socket.id].items;
                if (_it && (_it.wings || _it.horns || _it.halo)) {
                    socket.broadcast.emit('itemsChanged', { id: socket.id, items: _it });
                }
            } catch (e) {}
            // 👤 Character bhi newPlayer ke BAAD dobara bhejo — joinMatch
            // wala broadcast remote mesh banne se pehle gir sakta tha
            // (client pending me bhi rakhta hai, ye doosri safety hai).
            try {
                const _ch = publicCharacterData(players[socket.id]);
                if (_ch.characterCode) {
                    socket.broadcast.emit('characterChanged', { id: socket.id, character: _ch, characterId: _ch.characterId, characterCode: _ch.characterCode, skinId: _ch.skinId, skinCode: _ch.skinCode });
                }
            } catch (e) {}
            
            // 🎨🚗 Gun skins + car bhi newPlayer ke BAAD dobara bhejo (race fix).
            try {
                const _gs = players[socket.id].gunSkins;
                if (_gs && Object.keys(_gs).some((k) => _gs[k])) {
                    socket.broadcast.emit('gunSkinsChanged', { id: socket.id, gunSkins: _gs });
                }
                if (players[socket.id].car) {
                    socket.broadcast.emit('carChanged', { id: socket.id, car: players[socket.id].car });
                }
            } catch (e) {}
            // 🌟 Screenshot ke mutabiq join notification (Green color text ke liye identifier)
            io.emit('playerJoinedNotif', players[socket.id].name);
            // 🌍 W.W.P — naam badla to permanent entry me bhi update karo.
            const rk = players[socket.id].regKey;
            if (rk && registeredPlayers[rk]) {
                registeredPlayers[rk].name = players[socket.id].name;
                registeredPlayers[rk].lastSeen = Date.now();
                saveRegisteredPlayers();
            }
            broadcastPlayersList();
        }
    });

    // 🆔 + 🌍 W.W.P — client apni profile bhejta hai (login par, PLAY par,
    // reconnect par): { id, name, pfp, email, isGoogle, uid }. Server use
    // PERMANENT registry (players.json) me save karta hai aur list sab ko
    // broadcast karta hai (admin ka W.W.P panel usi se bharta hai).
    socket.on('setPlayerProfile', (profile) => {
        if (!players[socket.id] || !profile || typeof profile !== 'object') return;
        const pid = String(profile.id || '').replace(/[^0-9]/g, '').substring(0, 6);
        if (!/^[0-9]{6}$/.test(pid)) return; // galat ID — ignore karo.
        const key = playerRegKey(profile, pid);
        // ID pehle se kisi AUR registered player ki to nahi? (takrao — client nayi ID banaye.)
        const taken = Object.keys(registeredPlayers).some((k) => k !== key && registeredPlayers[k] && registeredPlayers[k].playerId === pid);
        if (taken) { socket.emit('playerIdTaken'); return; }
        // 🗑️ W.W.P se nikala hua player — dobara login tak wapas na aye.
        // Isi socket par dobara profile aaye (PLAY/lobby build/PFP) to ignore karo;
        // NAYA socket (dobara login) ho to list se block hata kar wapas aane do.
        if (removedWWPKeys.has(key)) {
            if (players[socket.id] && players[socket.id].regKey === key) return; // purana socket — ignore.
            removedWWPKeys.delete(key); // naya login — wapas aa gaya.
        }
        // 👑 BAN / DISABLE — admin ne block kiya ho to login hi nahi hone do.
        const prev = registeredPlayers[key] || {};
        const prevStatus = prev.status || 'active';
        if (prevStatus === 'banned') { try { socket.emit('youAreBanned', {}); } catch (e) {} try { socket.disconnect(true); } catch (e) {} return; }
        if (prevStatus === 'disabled') { try { socket.emit('youAreDisabled', {}); } catch (e) {} try { socket.disconnect(true); } catch (e) {} return; }
        // Permanent entry — ek dafa login to hamesha list me.
        // (status + pendingGifts bachao — ye admin actions se bante hain.)
        registeredPlayers[key] = {
            key: key,
            name: String(profile.name || players[socket.id].name || 'Player').substring(0, 30),
            playerId: pid,
            pfp: String(profile.pfp || '').substring(0, 40000),
            email: String(profile.email || '').substring(0, 100),
            isGoogle: !!profile.isGoogle,
            uid: String(profile.uid || '').substring(0, 100),
            lastSeen: Date.now(),
            status: prevStatus,
            pendingGifts: Array.isArray(prev.pendingGifts) ? prev.pendingGifts : [],
            // 📍 Location (city/region/country) — client Allow kare to aati hai.
            // Nayi location ho to overwrite, warna purani bachao (retry/fail par na mite).
            loc: (profile.loc && typeof profile.loc === 'object' && (profile.loc.city || profile.loc.country))
                ? { city: String(profile.loc.city || '').substring(0, 60), region: String(profile.loc.region || '').substring(0, 60), country: String(profile.loc.country || '').substring(0, 60) }
                : (prev.loc || null),
            // 👤 Gender + DOB — valid aaye to save, warna purana bachao.
            gender: (validatePersonalProfileServer(profile.gender, profile.dob) || {}).gender || prev.gender || '',
            dob: (validatePersonalProfileServer(profile.gender, profile.dob) || {}).dob || prev.dob || ''
        };
        players[socket.id].regKey = key;
        players[socket.id].playerId = pid;
        players[socket.id].name = registeredPlayers[key].name;
        players[socket.id].pfp = registeredPlayers[key].pfp;
        players[socket.id].email = registeredPlayers[key].email;
        players[socket.id].isGoogle = registeredPlayers[key].isGoogle;
        saveRegisteredPlayers();
        broadcastPlayersList();
        // ✅ Profile accept ho gayi (ban/disable nahi hai) — client apna
        // purana banned/disabled flag saaf kar le (PLAY wapas enable ho).
        try { socket.emit('profileAccepted', { status: 'active', gender: registeredPlayers[key].gender || '', dob: registeredPlayers[key].dob || '' }); } catch (e) {} // 👤 owner ko apna profile wapis (dusro ko nahi).
        // 🎁 Pending gifts (offline me admin ne bheje the) — ab de do.
        const pending = registeredPlayers[key].pendingGifts || [];
        if (pending.length > 0) {
            registeredPlayers[key].pendingGifts = [];
            saveRegisteredPlayers();
            pending.forEach((g, i) => {
                setTimeout(() => { try { socket.emit('giftReceived', g); } catch (e) {} }, 400 * (i + 1));
            });
        }
        // 👥 Friends — login par apni friends list + pending requests bhejo
        // (offline me aayi requests F.Req me dikh jayengi). Friends ko bhi
        // online status update bhejo.
        sendFriendsUpdate(key);
        notifyFriendsOf(key);
    });

    // 👤 GENDER + DOB save — modal se aata hai. Sirf apni registry entry
    // me save; ack sirf owner ko (gender+age), admin ko playersList me
    // gender+age, dusre players ko kuch nahi.
    socket.on('setPersonalProfile', (data) => {
        try {
            const me = players[socket.id];
            const key = me && me.regKey;
            if (!key || !registeredPlayers[key]) { socket.emit('personalProfileError', { reason: 'no-profile' }); return; }
            const v = validatePersonalProfileServer(data && data.gender, data && data.dob);
            if (!v) { socket.emit('personalProfileError', { reason: 'invalid' }); return; }
            registeredPlayers[key].gender = v.gender;
            registeredPlayers[key].dob = v.dob;
            registeredPlayers[key].lastSeen = Date.now();
            saveRegisteredPlayers();
            socket.emit('personalProfileSaved', { gender: v.gender, age: v.age });
            broadcastPlayersList();
        } catch (e) {}
    });

    // 👑 ADMIN ACTIONS — Ban / Disable / Enable / Unban (sirf admin).
    socket.on('adminSetStatus', (data) => {
        if (!isAdminSocket(socket)) { try { socket.emit('adminActionFailed', { reason: 'not-admin' }); } catch (e) {} return; }
        if (!data || typeof data !== 'object') return;
        const key = String(data.key || '').trim();
        const status = String(data.status || '').trim();
        if (!key || !registeredPlayers[key]) { try { socket.emit('adminActionFailed', { reason: 'no-player' }); } catch (e) {} return; }
        if (status !== 'active' && status !== 'banned' && status !== 'disabled') return;
        // Admin khud ko ban/disable nahi kar sakta.
        if (players[socket.id] && players[socket.id].regKey === key) { try { socket.emit('adminActionFailed', { reason: 'self' }); } catch (e) {} return; }
        registeredPlayers[key].status = status;
        saveRegisteredPlayers();
        // Online ho to foran kick karo (banned/disabled).
        if (status === 'banned') kickPlayerSocket(key, 'youAreBanned');
        else if (status === 'disabled') kickPlayerSocket(key, 'youAreDisabled');
        broadcastPlayersList();
        try { socket.emit('adminActionDone', { key, status }); } catch (e) {}
    });

    // 🗑️ ADMIN — W.W.P se player nikalo (sirf admin). Player dobara login
    // kare to wapas aa jayega; tab tak list se gayab rahega (khelta rahega,
    // sirf W.W.P list se nikalta hai — ban nahi hota).
    socket.on('adminRemovePlayer', (data) => {
        if (!isAdminSocket(socket)) { try { socket.emit('adminRemovePlayerResult', { ok: false, reason: 'not-admin' }); } catch (e) {} return; }
        if (!data || typeof data !== 'object') return;
        const key = String(data.key || '').trim();
        if (!key || !registeredPlayers[key]) { try { socket.emit('adminRemovePlayerResult', { ok: false, reason: 'no-player' }); } catch (e) {} return; }
        // Admin khud ko nahi nikal sakta.
        if (players[socket.id] && players[socket.id].regKey === key) { try { socket.emit('adminRemovePlayerResult', { ok: false, reason: 'self' }); } catch (e) {} return; }
        const removed = registeredPlayers[key];
        delete registeredPlayers[key];
        saveRegisteredPlayers();
        removedWWPKeys.add(key);
        // Online ho to usko bata do (wo khelta rahe, bas W.W.P se gayab).
        const sid = findSocketIdByRegKey(key);
        if (sid) { try { io.to(sid).emit('wwpRemoved', {}); } catch (e) {} }
        broadcastPlayersList();
        try { socket.emit('adminRemovePlayerResult', { ok: true, key, name: removed.name || 'Player', playerId: removed.playerId || '??????' }); } catch (e) {}
    });

    // 👑 ADMIN GIFTS — Send Diamonds / Coins / Skins / Characters (sirf admin).
    // Currency admin ke apne balance se jati hai (client giftSent par kat-ta hai).
    socket.on('adminGift', (data) => {
        if (!isAdminSocket(socket)) { try { socket.emit('giftFailed', { reason: 'not-admin' }); } catch (e) {} return; }
        if (!data || typeof data !== 'object') return;
        const key = String(data.key || '').trim();
        const gift = (data.gift && typeof data.gift === 'object') ? data.gift : null;
        if (!key || !registeredPlayers[key] || !gift) { try { socket.emit('giftFailed', { reason: 'no-player' }); } catch (e) {} return; }
        const type = String(gift.type || '').trim();
        const fromName = (players[socket.id] && players[socket.id].name) || 'Admin';
        let clean = null;
        if (type === 'diamonds' || type === 'coins') {
            const amount = Math.floor(Number(gift.amount) || 0);
            if (amount <= 0 || amount > 100000) { try { socket.emit('giftFailed', { reason: 'bad-amount' }); } catch (e) {} return; }
            clean = { type, amount, from: fromName, at: Date.now() };
        } else if (type === 'skin' || type === 'character') {
            const code = (gift.skinCode === null) ? null : String(gift.skinCode || '').trim();
            if (code !== null && !validateSkinCode(code)) { try { socket.emit('giftFailed', { reason: 'bad-skin' }); } catch (e) {} return; }
            clean = { type, skinId: String(gift.skinId || 'custom').substring(0, 40), skinName: String(gift.skinName || 'Skin').substring(0, 40), skinCode: code, from: fromName, at: Date.now() };
        } else { try { socket.emit('giftFailed', { reason: 'bad-type' }); } catch (e) {} return; }
        const where = deliverGiftToPlayer(key, clean);
        if (where === 'notfound') { try { socket.emit('giftFailed', { reason: 'no-player' }); } catch (e) {} return; }
        try { socket.emit('giftSent', { key, gift: clean, where }); } catch (e) {}
    });

    // 👥 FRIEND REQUEST — client #ID bhejta hai (6 digits),
    // server us ID wala player dhoondta hai aur request bhejta hai.
    socket.on('sendFriendRequest', (data) => {
        if (!players[socket.id]) return;
        const myKey = players[socket.id].regKey;
        if (!myKey) return;
        const pid = String((data && data.playerId) || '').replace(/[^0-9]/g, '').substring(0, 6);
        if (!/^[0-9]{6}$/.test(pid)) { try { socket.emit('friendRequestResult', { ok: false, reason: 'bad-id' }); } catch (e) {} return; }
        const targetKey = findRegKeyByPlayerId(pid);
        if (!targetKey) { try { socket.emit('friendRequestResult', { ok: false, reason: 'not-found' }); } catch (e) {} return; }
        if (targetKey === myKey) { try { socket.emit('friendRequestResult', { ok: false, reason: 'self' }); } catch (e) {} return; }
        if (areFriends(myKey, targetKey)) { try { socket.emit('friendRequestResult', { ok: false, reason: 'already-friends' }); } catch (e) {} return; }
        if (hasPendingRequest(myKey, targetKey)) { try { socket.emit('friendRequestResult', { ok: false, reason: 'already-sent' }); } catch (e) {} return; }
        // Ulti taraf se request pehle se aayi hui ho to seedha friends ban jao.
        if (hasPendingRequest(targetKey, myKey)) {
            friendsData.requests = friendsData.requests.filter((r) => !(r && r.fromKey === targetKey && r.toKey === myKey));
            addFriendship(myKey, targetKey);
            saveFriendsData();
            sendFriendsUpdate(myKey);
            sendFriendsUpdate(targetKey);
            try { socket.emit('friendRequestResult', { ok: true, reason: 'accepted-mutual' }); } catch (e) {}
            const sid = findSocketIdByRegKey(targetKey);
            if (sid) { try { io.to(sid).emit('friendRequestAccepted', { by: publicFriendProfile(myKey) }); } catch (e) {} }
            return;
        }
        friendsData.requests.push({ fromKey: myKey, toKey: targetKey, at: Date.now() });
        saveFriendsData();
        try { socket.emit('friendRequestResult', { ok: true, reason: 'sent' }); } catch (e) {}
        // Target online ho to foran batao, offline ho to pending rehti hai (login par milegi).
        sendFriendsUpdate(targetKey);
        const sid = findSocketIdByRegKey(targetKey);
        if (sid) { try { io.to(sid).emit('friendRequestReceived', { from: publicFriendProfile(myKey) }); } catch (e) {} }
    });

    // 👥 FRIEND REQUEST ACCEPT / DECLINE — sirf jis ko request aayi wo jawab de sakta hai.
    socket.on('respondFriendRequest', (data) => {
        if (!players[socket.id]) return;
        const myKey = players[socket.id].regKey;
        if (!myKey || !data || typeof data !== 'object') return;
        const fromKey = String(data.fromKey || '').trim();
        const accept = !!data.accept;
        if (!fromKey || !registeredPlayers[fromKey]) return;
        const idx = friendsData.requests.findIndex((r) => r && r.fromKey === fromKey && r.toKey === myKey);
        if (idx === -1) return; // aisi koi request nahi hai.
        friendsData.requests.splice(idx, 1);
        if (accept) addFriendship(myKey, fromKey);
        saveFriendsData();
        sendFriendsUpdate(myKey);
        sendFriendsUpdate(fromKey);
        const sid = findSocketIdByRegKey(fromKey);
        if (sid) {
            try { io.to(sid).emit(accept ? 'friendRequestAccepted' : 'friendRequestDeclined', { by: publicFriendProfile(myKey) }); } catch (e) {}
        }
    });

    // ❌ REMOVE FRIEND — dono taraf se dosti hatao, dono ko friendsUpdate bhejo.
    socket.on('removeFriend', (data) => {
        if (!players[socket.id]) return;
        const myKey = players[socket.id].regKey;
        if (!myKey || !data || typeof data !== 'object') return;
        const targetKey = String(data.key || '').trim();
        if (!targetKey || !registeredPlayers[targetKey]) return;
        if (!areFriends(myKey, targetKey)) { try { socket.emit('removeFriendResult', { ok: false, reason: 'not-friends' }); } catch (e) {} return; }
        removeFriendship(myKey, targetKey);
        // Usi player ki doosri key (purana browser / purani app.js — regKey badal
        // gaya ho) se dosti bhi hatao, warna friend doosri key se wapas aa jata hai.
        const targetPid = (registeredPlayers[targetKey] || {}).playerId || '';
        if (targetPid) {
            Object.keys(registeredPlayers).forEach((k) => {
                if (k !== targetKey && registeredPlayers[k] && registeredPlayers[k].playerId === targetPid) removeFriendship(myKey, k);
            });
        }
        // Dono ke beech ki pending requests bhi saaf karo (warna Accept se dosti wapas aa jaye).
        friendsData.requests = friendsData.requests.filter((r) => !(r && ((r.fromKey === myKey && r.toKey === targetKey) || (r.fromKey === targetKey && r.toKey === myKey))));
        if (!saveFriendsData()) {
            // Save nahi hua — removal wapas lo, warna restart par friend wapas aa jayega.
            addFriendship(myKey, targetKey);
            try { socket.emit('removeFriendResult', { ok: false, reason: 'save-failed' }); } catch (e) {} return;
        }
        // 👥 Dost nahi rahe to shared lobby bhi khatam (dono taraf se).
        leaveLobbyGroup(myKey);
        leaveLobbyGroup(targetKey);
        console.log('❌ ' + (players[socket.id].name || myKey) + ' removed friend ' + (registeredPlayers[targetKey].name || targetKey));
        sendFriendsUpdate(myKey);
        sendFriendsUpdate(targetKey);
        try { socket.emit('removeFriendResult', { ok: true, removed: publicFriendProfile(targetKey) }); } catch (e) {}
        const sid = findSocketIdByRegKey(targetKey);
        if (sid) { try { io.to(sid).emit('friendRemoved', { by: publicFriendProfile(myKey) }); } catch (e) {} }
    });

    // 💬 FRIEND CHAT — ek friend ko private message (sirf friends ke beech).
    // Live delivery hi hoti hai (server par save nahi hoti — history client
    // ke localStorage me rehti hai). Friend offline ho to sender ko 'offline'.
    socket.on('sendFriendMessage', (data) => {
        if (!players[socket.id]) return;
        const myKey = players[socket.id].regKey;
        if (!myKey || !data || typeof data !== 'object') return;
        const toKey = String(data.toKey || '').trim();
        const text = String(data.text || '').trim().slice(0, 500);
        if (!toKey || !text) return;
        if (!registeredPlayers[toKey]) { try { socket.emit('friendMessageResult', { ok: false, reason: 'not-found' }); } catch (e) {} return; }
        if (!areFriends(myKey, toKey)) { try { socket.emit('friendMessageResult', { ok: false, reason: 'not-friends' }); } catch (e) {} return; }
        const sid = findSocketIdByRegKey(toKey);
        if (!sid) { try { socket.emit('friendMessageResult', { ok: false, reason: 'offline' }); } catch (e) {} return; }
        try { io.to(sid).emit('friendMessage', { from: publicFriendProfile(myKey), text, time: Date.now() }); } catch (e) {}
        try { socket.emit('friendMessageResult', { ok: true, toKey }); } catch (e) {}
    });

    // 🔵🔴 JOIN MATCH — team map par 5v5: blue 5 + red 5 = 10, room full.
    // Team server deta hai, hamesha chhoti team me — 50/50 balance
    // (red 3 blue 7 kabhi nahi hoga, farq zyada se zyada 1 ka).
    socket.on('joinMatch', (data) => {
        if (!players[socket.id] || !data || typeof data !== 'object') return;
        const me = players[socket.id];
        const prevMapId = me.mapId || '';
        // 🖥️ SERVERS list ke liye map info (client bhejta hai).
        const wantMapId = String(data.mapId || '').replace(/[^A-Za-z0-9_-]/g, '').substring(0, 40);
        // 👥 LIMIT 10 — is map me pehle se 10 bande hain to 11th join NAHI
        // hoga (spectators is gintee me nahi). Pehle se isi map me khel
        // raha hai (dobara PLAY/reconnect) to use roko mat.
        const alreadyIn = me.inGame === true && !me.spectating && me.mapId === wantMapId && wantMapId;
        if (!alreadyIn && wantMapId && mapPlayerCount(wantMapId, socket.id) >= MAP_PLAYER_LIMIT) {
            try { socket.emit('joinMatchResult', { ok: false, reason: 'room-full', playerCount: MAP_PLAYER_LIMIT, limit: MAP_PLAYER_LIMIT }); } catch (e) {}
            broadcastServersList();
            return;
        }
        me.parkour = data.parkour === true;
        // 🖐️ Held weapon join par bhi sync (parkour me hamesha knife).
        if (data.gun1 === 'vita' || data.gun1 === 'ar9' || data.gun1 === 'shotgun') me.gun1 = data.gun1;
        if (data.gun2 === 'revolver' || data.gun2 === 'pistol') me.gun2 = data.gun2;
        if (['ar9', 'vita', 'shotgun', 'pistol', 'revolver', 'knife'].indexOf(data.heldWeapon) !== -1) me.heldWeapon = data.heldWeapon;
        if (me.parkour) me.heldWeapon = 'knife';
        try { socket.broadcast.emit('heldWeaponChanged', { id: socket.id, heldWeapon: me.heldWeapon, gun1: me.gun1, gun2: me.gun2 }); } catch (e) {}
        // 🔪 Custom knife join par bhi sync (parkour me bhi yahi knife chalti hai).
        if ('customKnife' in data) {
            const ck = validateCustomKnife(data.customKnife);
            if (ck !== undefined) {
                me.customKnife = ck;
                try { socket.broadcast.emit('customKnifeChanged', { id: socket.id, customKnife: me.customKnife }); } catch (e) {}
            }
        }
        // 🔫 Custom guns join par bhi sync.
        if ('customGuns' in data) {
            const cg = validateCustomGuns(data.customGuns);
            if (cg !== undefined) {
                me.customGuns = cg;
                try { socket.broadcast.emit('customGunsChanged', { id: socket.id, customGuns: me.customGuns }); } catch (e) {}
            }
        }
        // 🎨 Equipped gun skins join par bhi sync.
        if ('gunSkins' in data) {
            const gs = validateGunSkins(data.gunSkins);
            if (gs !== undefined) applyGunSkinsToPlayer(socket, gs);
        }
        // 🎨 Equipped car skin join par bhi sync.
        if ('carSkin' in data) applyCarSkin(socket, data.carSkin);
        // 🪽 Equipped items join par bhi sync.
        if ('items' in data) {
            const it = validateItems(data.items);
            if (it !== undefined) applyItemsToPlayer(socket, it);
        }
        // 👤 Equipped character/skin join par bhi sync.
        if ('character' in data) {
            const ch = validateCharacterData(data.character);
            if (ch !== undefined) applyCharacterToPlayer(socket, ch);
        }
        me.mapId = wantMapId;
        me.mapName = String(data.mapName || me.mapId).substring(0, 40);
        me.mapCategory = data.category === 'parkour' ? 'parkour' : 'deathmatch';
        me.spectating = false; me.spectateMapId = ''; me.spectateMapName = ''; me.spectateCategory = '';
        me.inGame = true;
        // 🌍 Shared BMW: WorldX chhoda to driver release; WorldX aaya to parked state bhejo.
        if (prevMapId === 'worldx' && me.mapId !== 'worldx') { releaseWorldCar(socket.id); maybeResetWorldCarIfEmpty(); }
        if (me.mapId === 'worldx') sendWorldCarTo(socket);
        broadcastServersList();
        if (data.teamMap !== true) {
            me.team = null; me.teamMap = false;
            try { socket.emit('joinMatchResult', { ok: true, team: null }); } catch (e) {}
            return;
        }
        // Pehle se team me hai (dobara PLAY/reconnect) — wahi team rakho.
        if (me.teamMap && me.team) {
            try { socket.emit('joinMatchResult', { ok: true, team: me.team, blue: teamCount('blue'), red: teamCount('red') }); } catch (e) {}
            return;
        }
        const blue = teamCount('blue'), red = teamCount('red');
        if (blue >= 5 && red >= 5) {
            // 🚫 ROOM FULL — 5+5=10 ho gaye, aur koi join nahi kar sakta.
            try { socket.emit('joinMatchResult', { ok: false, reason: 'room-full', blue, red }); } catch (e) {}
            return;
        }
        me.team = (blue <= red && blue < 5) ? 'blue' : 'red';
        if (me.team === 'red' && red >= 5) me.team = 'blue';
        me.teamMap = true;
        me.inGame = true;
        const counts = { blue: teamCount('blue'), red: teamCount('red') };
        try { socket.emit('joinMatchResult', { ok: true, team: me.team, blue: counts.blue, red: counts.red }); } catch (e) {}
        try { io.emit('teamCounts', counts); } catch (e) {}
    });

    // 👁 SPECTATE — map me sirf dekhne ghuso. 10 wali limit me NAHI gina
    // jata, body doosron ko nahi dikhti, na maar sakta hai na mar sakta hai.
    socket.on('joinSpectate', (data) => {
        if (!players[socket.id] || !data || typeof data !== 'object') return;
        const me = players[socket.id];
        me.spectating = true;
        me.spectateMapId = String(data.mapId || '').replace(/[^A-Za-z0-9_-]/g, '').substring(0, 40);
        me.spectateMapName = String(data.mapName || me.spectateMapId).substring(0, 40);
        me.spectateCategory = data.category === 'parkour' ? 'parkour' : 'deathmatch';
        me.inGame = false;
        me.team = null; me.teamMap = false; me.parkour = false;
        me.mapId = ''; me.mapName = ''; me.mapCategory = '';
        me.isDead = false; me.health = 100;
        releaseWorldCar(socket.id); // 🌍 Spectate gaya — shared driver release, car park rahegi.
        clearPlayerCar(socket); // 🚗 Spectator ka personal car nahi.
        maybeResetWorldCarIfEmpty();
        // Doosron ki screen se spectator ki body hata do.
        try { socket.broadcast.emit('playerDisconnect', socket.id); } catch (e) {}
        try { socket.emit('spectateResult', { ok: true, mapId: me.spectateMapId }); } catch (e) {}
        if (me.spectateMapId === 'worldx') sendWorldCarTo(socket); // 👁🌍 Spectator ko bhi parked/driven BMW dikhe.
        broadcastServersList();
    });
    socket.on('leaveSpectate', () => {
        const me = players[socket.id];
        if (!me) return;
        const wasWorldxSpectate = me.spectateMapId === 'worldx';
        me.spectating = false; me.spectateMapId = ''; me.spectateMapName = ''; me.spectateCategory = '';
        if (wasWorldxSpectate) { try { socket.emit('worldCarChanged', { car: null }); } catch (e) {} }
        broadcastServersList();
    });

    // 🎮 PLAYER STATE — game me ho ya lobby me (Friends list me Join ke liye).
    socket.on('playerState', (data) => {
        if (!players[socket.id]) return;
        const myKey = players[socket.id].regKey;
        if (!data || typeof data !== 'object') return;
        players[socket.id].inGame = data.inGame === true;
        // 👁 Game/lobby me gaya to spectate khatam.
        players[socket.id].spectating = false;
        players[socket.id].spectateMapId = ''; players[socket.id].spectateMapName = ''; players[socket.id].spectateCategory = '';
        // Lobby wapas — team chhor do (jagah khali, naya banda aa sakta hai).
        if (!players[socket.id].inGame) {
            releaseWorldCar(socket.id); // 🌍 Lobby wapis — shared release, car park rahegi.
            clearPlayerCar(socket); // 🚗 Lobby wapis — personal car gaya.
            players[socket.id].team = null;
            players[socket.id].teamMap = false;
            players[socket.id].parkour = false;
            players[socket.id].mapId = '';
            players[socket.id].mapName = '';
            players[socket.id].mapCategory = '';
            try { io.emit('teamCounts', { blue: teamCount('blue'), red: teamCount('red') }); } catch (e) {}
            maybeResetWorldCarIfEmpty(); // 🌍 Lobby gaya aur WorldX khali — BMW home.
        }
        // Game me gaya — lobby group se nikal jao (host tha to lobby dissolve).
        if (players[socket.id].inGame && myKey) leaveLobbyGroup(myKey);
        // Mere friends ko mera naya status batao (Join button / Game me wali line ke liye).
        if (myKey) notifyFriendsOf(myKey);
        broadcastServersList();
    });

    // 👥 JOIN LOBBY — dost ki lobby me khade ho jao (uska character side pe,
    // apna beech me). Game start NAHI hota — sirf lobby share hoti hai.
    socket.on('joinLobby', (data) => {
        if (!players[socket.id]) return;
        const myKey = players[socket.id].regKey;
        if (!myKey || !data || typeof data !== 'object') return;
        const targetKey = String(data.key || '').trim();
        if (!targetKey || !registeredPlayers[targetKey]) { try { socket.emit('joinLobbyResult', { ok: false, reason: 'not-found' }); } catch (e) {} return; }
        if (targetKey === myKey) { try { socket.emit('joinLobbyResult', { ok: false, reason: 'self' }); } catch (e) {} return; }
        if (!isPlayerOnline(targetKey)) { try { socket.emit('joinLobbyResult', { ok: false, reason: 'offline' }); } catch (e) {} return; }
        if (isPlayerInGame(targetKey)) { try { socket.emit('joinLobbyResult', { ok: false, reason: 'in-game' }); } catch (e) {} return; }
        // Root host nikalo — agar target kisi aur ki lobby me hai to usi host ki lobby join hogi.
        const targetSid = findSocketIdByRegKey(targetKey);
        const targetLobbyWith = (targetSid && players[targetSid] && players[targetSid].lobbyWith) || null;
        const hostKey = targetLobbyWith || targetKey;
        if (hostKey === myKey) { try { socket.emit('joinLobbyResult', { ok: false, reason: 'already-there' }); } catch (e) {} return; }
        if (players[socket.id].lobbyWith === hostKey) { try { socket.emit('joinLobbyResult', { ok: false, reason: 'already-there' }); } catch (e) {} return; }
        // 👥 Lobby limit — 4 players se zyada nahi (host + 3).
        if (lobbyGroupKeys(hostKey).length >= LOBBY_MAX_PLAYERS) { try { socket.emit('joinLobbyResult', { ok: false, reason: 'lobby-full' }); } catch (e) {} return; }
        players[socket.id].lobbyWith = hostKey;
        try { socket.emit('joinLobbyResult', { ok: true, hostKey, hostName: (registeredPlayers[hostKey] || {}).name || 'Player' }); } catch (e) {}
        sendLobbyUpdate(hostKey);
        // Host ko batao: koi uski lobby me aa gaya.
        const hostSid = findSocketIdByRegKey(hostKey);
        if (hostSid && hostSid !== socket.id) { try { io.to(hostSid).emit('lobbyJoined', { by: publicFriendProfile(myKey) }); } catch (e) {} }
    });

    // 🚪 LEAVE LOBBY — dost ki lobby se nikal kar apni khud ki lobby me wapas.
    socket.on('leaveLobby', () => {
        if (!players[socket.id]) return;
        const myKey = players[socket.id].regKey;
        if (!myKey) return;
        const hostKey = players[socket.id].lobbyWith;
        if (!hostKey) return;
        leaveLobbyGroup(myKey);
        sendEmptyLobbyUpdate(myKey);
        const hostSid = findSocketIdByRegKey(hostKey);
        if (hostSid) { try { io.to(hostSid).emit('lobbyLeft', { by: publicFriendProfile(myKey) }); } catch (e) {} }
    });

    // ✅ READY — lobby me PLAY dabane se pehle sab ko ready hona zaroori hai.
    socket.on('setReady', (data) => {
        if (!players[socket.id]) return;
        const myKey = players[socket.id].regKey;
        if (!myKey || !data || typeof data !== 'object') return;
        players[socket.id].ready = data.ready === true;
        // Apni group ko + friends ko naya ready status batao.
        const hostKey = players[socket.id].lobbyWith || myKey;
        sendLobbyUpdate(hostKey);
        notifyFriendsOf(myKey);
    });

    // 🎮 PARTY PLAY — PLAY dabao; sab ready hain to baaki members ko bhi game start ka signal.
    socket.on('partyPlay', () => {
        if (!players[socket.id]) return;
        const myKey = players[socket.id].regKey;
        if (!myKey) return;
        const hostKey = players[socket.id].lobbyWith || myKey;
        const keys = lobbyGroupKeys(hostKey);
        if (keys.length <= 1) { try { socket.emit('partyPlayResult', { ok: false, reason: 'solo' }); } catch (e) {} return; }
        const notReady = keys.filter((k) => !isPlayerReady(k)).map((k) => (registeredPlayers[k] || {}).name || 'Player');
        if (notReady.length) { try { socket.emit('partyPlayResult', { ok: false, reason: 'not-ready', notReady }); } catch (e) {} return; }
        keys.forEach((k) => {
            if (k === myKey) return;
            const sid = findSocketIdByRegKey(k);
            if (sid) { try { io.to(sid).emit('partyGameStart', { by: publicFriendProfile(myKey) }); } catch (e) {} }
        });
        try { socket.emit('partyPlayResult', { ok: true }); } catch (e) {}
    });

    // 🌟 Chat Message Handler - SIRF EK BAAR (doosra duplicate wala block DELETE karo)
    socket.on('sendChatMessage', (data) => {
        // Naya client object bhejta hai {id, message}, purana client sirf string
        const text = (typeof data === 'string' ? data : (data && data.message)) || '';
        const msgId = (data && data.id) ? data.id : (socket.id + '-' + Date.now());
        if (players[socket.id] && typeof text === 'string' && text.trim() !== '') {
            // broadcast, io.emit nahi. Sender apna message khud dikha deta hai.
            socket.broadcast.emit('chatMessage', {
                id: msgId,
                name: players[socket.id].name,
                message: text.trim()
            });
        }
    });

    socket.on('playerMovement', (movementData) => {
        // 👁 Spectator ki body broadcast NAHI hoti (doosron ko na dikhe).
        if (players[socket.id] && players[socket.id].spectating) return;
        if (players[socket.id] && !players[socket.id].isDead) {
            players[socket.id].x = movementData.x;
            players[socket.id].y = movementData.y;
            players[socket.id].z = movementData.z;
            players[socket.id].yaw = movementData.yaw;
            players[socket.id].pitch = movementData.pitch;
            players[socket.id].isMoving = movementData.isMoving;
            players[socket.id].isCrouching = movementData.isCrouching;
            // 💪 Pushups — server terminal me dikhega (naye server ki pehchan).
            if (movementData.isDoingPushups && !players[socket.id].isDoingPushups) {
                console.log(`💪 ${players[socket.id].name} started pushups`);
            }
            if (!movementData.isDoingPushups && players[socket.id].isDoingPushups) {
                console.log(`💪 ${players[socket.id].name} stopped pushups`);
            }
            players[socket.id].isDoingPushups = !!movementData.isDoingPushups; // 💪 Pushups.
            // 😂 Emotes — dance/laugh (playerMoved broadcast me khud chala jata hai).
            players[socket.id].emote = (movementData.emote === 'dance' || movementData.emote === 'laugh') ? movementData.emote : '';
            // 🎒 Slot 1 gun (AR-9/VITA) — client se aata hai, baaki players ko dikhta hai.
            if (movementData.gun1 === 'vita' || movementData.gun1 === 'ar9' || movementData.gun1 === 'shotgun') {
                players[socket.id].gun1 = movementData.gun1;
            }
            if (movementData.gun2 === 'revolver' || movementData.gun2 === 'pistol') {
                players[socket.id].gun2 = movementData.gun2;
            }
            // 🖐️ Haath wala weapon — sirf jaani-pehchani ids.
            if (['ar9', 'vita', 'shotgun', 'pistol', 'revolver', 'knife'].indexOf(movementData.heldWeapon) !== -1) {
                players[socket.id].heldWeapon = players[socket.id].parkour ? 'knife' : movementData.heldWeapon;
            }

            // 🎨 gunSkins har frame NAHI bhejo (5KB) — sirf setGunSkins / join par jati hai.
            const _pm = Object.assign({}, players[socket.id]); delete _pm.gunSkins; delete _pm.car; delete _pm.customKnife; delete _pm.customGuns; delete _pm.items; delete _pm.characterCode; delete _pm.skinCode; delete _pm.skin; // 🔪🔫🪽👤 custom knife/gun/item/character/skin codes har frame nahi (ids rehte hain).
            socket.broadcast.emit('playerMoved', { id: socket.id, player: _pm });
        }
    });

    // 🎨 Har player ki apni skin — client apni skin ka code bhejta hai
    // (join par aur jab bhi skin badle), server use save karke baaki
    // players ko bhejta hai, taake har player ko uski apni skin dikhe.
    socket.on('setPlayerSkin', (code) => {
        const me = players[socket.id];
        if (!me) return;
        if (!validateSkinCode(code)) return; // Galat PX2/PX1 — purani skin waisi rahe.
        me.skin = code;
        me.skinCode = code;
        if (!me.skinId || me.skinId === 'none') me.skinId = 'custom';
        console.log(`Skin set for ${me.name} (${socket.id}): ${code.substring(0, 30)}...`);
        socket.broadcast.emit('playerSkinChanged', { id: socket.id, skin: me.skin });
        try {
            const _ch = publicCharacterData(me);
            socket.broadcast.emit('characterChanged', { id: socket.id, character: _ch, characterId: _ch.characterId, characterCode: _ch.characterCode, skinId: _ch.skinId, skinCode: _ch.skinCode });
        } catch (e) {}
    });

    // 👤 Equipped character/skin equip/unequip — validate, save, baaki
    // sab ko broadcast. Late joiners ko currentPlayers me khud milta
    // hai, shared lobby walon ko lobbyUpdate se side character par.
    socket.on('setCharacter', (data) => {
        const me = players[socket.id];
        if (!me) return;
        const ch = validateCharacterData(data);
        if (ch === undefined) return; // Galat code/id — purana character/skin waisa rahe.
        applyCharacterToPlayer(socket, ch);
    });

    // 👤 Game me ghusne wala sab ke current character dobara maangta
    // hai — koi characterChanged broadcast race me gira ho to yahan se
    // pakka lag jaye (items wala requestItemsSync jaisa).
    socket.on('requestCharacterSync', () => {
        Object.keys(players).forEach((pid) => {
            if (pid === socket.id) return;
            const p = players[pid];
            if (!p) return;
            const _ch = publicCharacterData(p);
            if (_ch.characterCode || _ch.skinId !== 'none' || _ch.skinCode) {
                try { socket.emit('characterChanged', { id: pid, character: _ch, characterId: _ch.characterId, characterCode: _ch.characterCode, skinId: _ch.skinId, skinCode: _ch.skinCode }); } catch (e) {}
            }
        });
    });

    // 🎨 Equipped gun skins — client apni equipped gun skins bhejta hai
    // (join par aur jab bhi equip/unequip kare), server save karke baaki
    // players ko bhejta hai, taake har player ko doosre ki gun ki skin dikhe.
    // Validate: sirf jaani-pehchani guns, pixels sirf base36 chars, size limit.
    // 🖐️ Held weapon switch — client switch/equip/join par bhejta hai,
    // server validate karke baaki sab ko broadcast karta hai taake
    // samne wale ko haath me wahi weapon dikhe.
    socket.on('setHeldWeapon', (data) => {
        const me = players[socket.id];
        if (!me || !data || typeof data !== 'object') return;
        if (data.gun1 === 'vita' || data.gun1 === 'ar9' || data.gun1 === 'shotgun') me.gun1 = data.gun1;
        if (data.gun2 === 'revolver' || data.gun2 === 'pistol') me.gun2 = data.gun2;
        if (['ar9', 'vita', 'shotgun', 'pistol', 'revolver', 'knife'].indexOf(data.heldWeapon) === -1) return;
        me.heldWeapon = me.parkour ? 'knife' : data.heldWeapon;
        socket.broadcast.emit('heldWeaponChanged', { id: socket.id, heldWeapon: me.heldWeapon, gun1: me.gun1, gun2: me.gun2 });
    });

    socket.on('setGunSkins', (data) => {
        const me = players[socket.id];
        if (!me) return;
        const gs = validateGunSkins(data);
        if (gs === undefined) return; // Galat PXGS — purani skins waisi rahen.
        applyGunSkinsToPlayer(socket, gs);
    });

    // 🎨 Game me ghusne wala sab ki current gun skins dobara maangta hai.
    socket.on('requestGunSkinsSync', () => {
        Object.keys(players).forEach((pid) => {
            if (pid === socket.id) return;
            const p = players[pid];
            if (p && p.gunSkins && Object.keys(p.gunSkins).some((k) => p.gunSkins[k])) {
                try { socket.emit('gunSkinsChanged', { id: pid, gunSkins: p.gunSkins }); } catch (e) {}
            }
        });
    });

    // 🚗 Car state — spawn/drive/exit/despawn. ~10Hz throttle (active/
    // driver badle to foran), PXCAR code sirf spawn par validate hota hai.
    socket.on('carState', (data) => {
        const me = players[socket.id];
        if (!me || !data || typeof data !== 'object') return;
        if (data.active !== true) { clearPlayerCar(socket); return; } // personal hi saaf — shared kabhi nahi
        if (worldCar.driverId === socket.id) return; // 🌍 Shared chala raha hai — personal spawn nahi.
        if (me.spectating || me.parkour || me.inGame !== true) return; // parkour/spectate me car nahi
        const num = (v, lo, hi) => {
            const n = Number(v);
            return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : null;
        };
        const x = num(data.x, -2000, 2000), y = num(data.y, -50, 500), z = num(data.z, -2000, 2000);
        const heading = num(data.heading, -100, 100), speed = num(data.speed, -15, 45), steer = num(data.steer, -1, 1);
        if (x === null || y === null || z === null || heading === null || speed === null || steer === null) return;
        let code = me.car ? me.car.code : null;
        if (data.code !== undefined) {
            const validated = validatePXCAR(data.code);
            if (validated === undefined) return; // Galat PXCAR — ignore.
            code = validated;
        }
        if (!code) return; // Bina code ke car nahi (spawn par code lazmi).
        const driver = data.driver === true;
        const now = Date.now();
        const hadCar = !!me.car;
        const codeChanged = !hadCar || me.car.code !== code || me.car.modelId !== (CAR_MODELS[data.carId] ? data.carId : (CAR_MODELS[data.modelId] ? data.modelId : 'bmw_m3'));
        const stateChanged = !hadCar || me.car.driver !== driver;
        const _modelId = CAR_MODELS[data.carId] ? data.carId : (CAR_MODELS[data.modelId] ? data.modelId : 'bmw_m3');
        me.car = {
            active: true, x, y, z, heading, speed, steer, driver,
            name: CAR_MODELS[_modelId], carId: _modelId, modelId: _modelId, code
        };
        if (!stateChanged && now - (me.lastCarAt || 0) < 90) return; // throttle broadcast
        me.lastCarAt = now;
        // Code har broadcast me nahi — sirf spawn/code-change par (bara hota hai).
        const out = Object.assign({}, me.car);
        if (!codeChanged) delete out.code;
        socket.broadcast.emit('carChanged', { id: socket.id, car: out });
    });

    // 🚗 Game me ghusne wala sab ke current cars dobara maangta hai.
    socket.on('requestCarSync', () => {
        Object.keys(players).forEach((pid) => {
            if (pid === socket.id) return;
            const p = players[pid];
            if (p && p.car) {
                try { socket.emit('carChanged', { id: pid, car: p.car }); } catch (e) {}
            }
        });
    });

    // 🎨🚗 Equipped car skin — validate, save; shared BMW driver ho to
    // world car par foran apply + broadcast (code ke saath).
    socket.on('setCarSkin', (data) => { applyCarSkin(socket, data); });

    // 🌍🚗 WORLDX SHARED BMW M3 — claim/drive/exit/sync.
    socket.on('requestWorldCarSync', () => {
        const me = players[socket.id];
        if (!me || !isWorldCarAudience(me)) return;
        sendWorldCarTo(socket);
    });
    socket.on('worldCarEnter', (data) => {
        const me = players[socket.id];
        const fail = (reason) => { try { socket.emit('worldCarResult', { ok: false, reason, car: worldCarPayload(false, true) }); } catch (e) {} };
        if (!me || me.inGame !== true || me.spectating || me.parkour || me.mapId !== 'worldx') return fail('not-worldx');
        if (me.isDead) return fail('dead');
        if (me.car && me.car.driver) return fail('driving-personal');
        if (worldCar.driverId === socket.id) { // pehle se driver (reconnect/retry)
            try { socket.emit('worldCarResult', { ok: true, car: worldCarPayload(false, true) }); } catch (e) {}
            return;
        }
        if (worldCar.driverId) return fail('occupied');
        const px = _worldCarNum(data && data.x, -2000, 2000);
        const pz = _worldCarNum(data && data.z, -2000, 2000);
        const cx = px === null ? (Number(me.x) || 0) : px;
        const cz = pz === null ? (Number(me.z) || 0) : pz;
        const dx = cx - worldCar.x, dz = cz - worldCar.z;
        if (dx * dx + dz * dz > 4.5 * 4.5) return fail('too-far');
        worldCar.driverId = socket.id;
        worldCar.driverName = me.name || 'Player';
        worldCar.speed = 0; worldCar.steer = 0;
        // 🚗 Driver ka selected model shared BMW par (M3 DEV/blue, M4, ya M5).
        const _sk = me.carSkin || { id: 'default_blue', code: null, modelId: 'bmw_m3', name: 'BMW M3' };
        worldCar.skinId = _sk.id; worldCar.skinCode = _sk.code;
        worldCar.modelId = _sk.modelId || 'bmw_m3'; worldCar.name = _sk.name || CAR_MODELS[worldCar.modelId];
        broadcastWorldCar(null, false, true);
        try { socket.emit('worldCarResult', { ok: true, car: worldCarPayload(false, true) }); } catch (e) {}
    });
    socket.on('worldCarState', (data) => {
        const me = players[socket.id];
        if (!me || worldCar.driverId !== socket.id) return; // sirf granted driver
        if (me.inGame !== true || me.spectating || me.mapId !== 'worldx') { releaseWorldCar(socket.id); return; }
        if (!applyWorldCarPos(data)) return;
        const now = Date.now();
        if (now - lastWorldCarAt < 90) return; // ~10Hz throttle
        lastWorldCarAt = now;
        broadcastWorldCar(socket.id, false); // driver ko echo nahi
    });
    socket.on('worldCarExit', (data) => {
        if (worldCar.driverId !== socket.id) return;
        releaseWorldCar(socket.id, data); // car yahi park, agla player le sakta hai
    });

    // 🔪 Custom block knife equip/unequip — validate, save, baaki sab ko
    // broadcast. Late joiners ko currentPlayers me khud mil jati hai.
    socket.on('setCustomKnife', (data) => {
        const me = players[socket.id];
        if (!me) return;
        const ck = validateCustomKnife(data);
        if (ck === undefined) return; // Galat code — purani knife waisi rahe.
        me.customKnife = ck;
        socket.broadcast.emit('customKnifeChanged', { id: socket.id, customKnife: me.customKnife });
    });

    // 🔫 Custom block guns equip/unequip — validate, save, baaki sab ko
    // broadcast. Late joiners ko currentPlayers me khud mil jati hain.
    socket.on('setCustomGuns', (data) => {
        const me = players[socket.id];
        if (!me) return;
        const cg = validateCustomGuns(data);
        if (cg === undefined) return; // Galat code — purani guns waisi rahen.
        me.customGuns = cg;
        socket.broadcast.emit('customGunsChanged', { id: socket.id, customGuns: me.customGuns });
    });

    // 🪽 Equipped items equip/unequip — slot type validate, save, baaki
    // sab ko broadcast. Late joiners ko currentPlayers me khud milte hain,
    // shared lobby walon ko lobbyUpdate se side character par dikhte hain.
    socket.on('setItems', (data) => {
        const me = players[socket.id];
        if (!me) return;
        const it = validateItems(data);
        if (it === undefined) return; // Galat code/type — purane items waisay rahen.
        applyItemsToPlayer(socket, it);
    });

    // 🪽 Game me ghusne wala sab ke current items dobara maangta hai —
    // koi itemsChanged broadcast race me gira ho (remote mesh banne se
    // pehle) to wings/horns/halo yahan se pakke lag jayen.
    socket.on('requestItemsSync', () => {
        Object.keys(players).forEach((pid) => {
            if (pid === socket.id) return;
            const p = players[pid];
            if (p && p.items && (p.items.wings || p.items.horns || p.items.halo)) {
                try { socket.emit('itemsChanged', { id: pid, items: p.items }); } catch (e) {}
            }
        });
    });

    // 🏁 Parkour finish — score + best time sab ko bhejo (Tab panel).
    socket.on('parkourScore', (data) => {
        const me = players[socket.id];
        if (!me || me.spectating || !data || typeof data !== 'object') return; // 👁 spectator ka score nahi.
        const coins = Math.max(0, Math.min(100000, Number(data.coins) || 0));
        const bestMs = Math.max(0, Math.min(3600000, Number(data.bestMs) || 0));
        me.matchCoins = coins;
        if (bestMs > 0 && (!me.parkourBestMs || bestMs < me.parkourBestMs)) me.parkourBestMs = bestMs;
        io.emit('parkourScoreUpdate', { id: socket.id, name: me.name || 'Player', playerId: me.playerId || '', coins: me.matchCoins, bestMs: me.parkourBestMs || 0 });
    });

    socket.on('playerHit', (data) => {
        const attackerId = socket.id;
        const target = players[data.targetId];
        // 🏃 Parkour map — damage 0. Parkour wala na maar sakta hai, na
        // use koi maar sakta hai.
        if ((players[attackerId] && players[attackerId].parkour) || (target && target.parkour)) return;
        // 👁 Spectator na maar sakta hai, na use koi maar sakta hai.
        if ((players[attackerId] && players[attackerId].spectating) || (target && (target.spectating || target.inGame !== true))) return;
        // 👻 Ghost hit band — attacker bhi game me ho aur dono ek hi map
        // me hon, warna lobby/doosre map wala banda "bug player" ban kar
        // khada dikhta tha aur marta nahi tha.
        if (!players[attackerId] || players[attackerId].inGame !== true) return;
        if (target && players[attackerId].mapId && target.mapId && players[attackerId].mapId !== target.mapId) return;

        if (target && !target.isDead) {
            target.health -= data.damage;
            io.emit('spawnBlood', { x: data.x, y: data.y, z: data.z });

            if (target.health <= 0) {
                target.health = 0;
                target.isDead = true;
                target.deaths++;
                target.matchDeaths++; // 🏁 Is match ki death (results panel).

                if (players[attackerId] && attackerId !== data.targetId) {
                    players[attackerId].kills++;
                    players[attackerId].matchKills++; // 🏁 Is match ka kill (results panel).
                }

                io.emit('playerStatsUpdate', { 
                    targetId: data.targetId, 
                    targetDeaths: target.deaths, 
                    attackerId: attackerId, 
                    attackerKills: players[attackerId] ? players[attackerId].kills : 0,
                    // 🎯 Headshot (HEADSHOT +5 XP) — client bhejta hai (isHeadshot flag);
                    // purana client (flag nahi) ke liye 100 damage = headshot (fallback).
                    isHeadshot: data.isHeadshot === true || (data.damage || 0) >= 100,
                    isMidAir: (target.y || 0) > 1.7,
                    // 🦅 Shooter mid-air — hum hawa me reh ke marein (shooter ki y).
                    isShooterMidAir: !!(players[attackerId] && (players[attackerId].y || 0) > 1.7),
                    // 🔪 180° — peeche se mara (shooter target ki peeth ki taraf).
                    // Target ka facing: mesh rotation.y = yaw + PI -> (-sin yaw, -cos yaw).
                    isBackstab: (() => {
                        const atk = players[attackerId];
                        if (!atk || !target) return false;
                        const dx = (atk.x || 0) - (target.x || 0), dz = (atk.z || 0) - (target.z || 0);
                        const dist = Math.sqrt(dx * dx + dz * dz);
                        if (dist <= 0.01) return false;
                        const fx = -Math.sin(target.yaw || 0), fz = -Math.cos(target.yaw || 0);
                        const dot = (fx * dx + fz * dz) / dist;
                        return dot < -0.7; // peeche se (~135° se zyada angle).
                    })()
                });

                if (target.car) {
                    target.car = null;
                    io.emit('carChanged', { id: data.targetId, car: null }); // 🚗 Mara — personal car despawn.
                }
                releaseWorldCar(data.targetId); // 🌍 Mara — shared release, car wahi park rahegi.
                io.emit('playerDied', { id: data.targetId });

                setTimeout(() => {
                    if (players[data.targetId]) {
                        target.health = 100;
                        target.isDead = false;
                        target.x = (Math.random() - 0.5) * 20;
                        target.z = (Math.random() - 0.5) * 20;
                        target.y = 1.62;
                        io.emit('playerRespawned', { id: data.targetId, player: target });
                    }
                }, 2000);
            } else {
                io.emit('playerHealthUpdate', { id: data.targetId, health: target.health });
            }
        }
    });

    // ⚡ Client safety-net: respawn event miss ho gaya ho to client
    // maangta hai — mara hua in-game player foran revive.
    socket.on('requestRespawn', () => {
        const me = players[socket.id];
        if (!me || !me.isDead || me.inGame !== true || matchEnding) return;
        me.health = 100;
        me.isDead = false;
        me.x = (Math.random() - 0.5) * 20;
        me.z = (Math.random() - 0.5) * 20;
        me.y = 1.62;
        io.emit('playerRespawned', { id: socket.id, player: me });
    });

    // 🔍 Matchmaking — client PLAY dabake match dhoondta hai; server
    // online players + match ka time bhejta hai (MATCH FOUND ke liye).
    socket.on('requestMatchInfo', () => {
        if (!players[socket.id]) return;
        try {
            socket.emit('matchInfo', {
                online: Object.keys(players).length,
                timeLeft: matchTimeLeft,
                ending: !!matchEnding
            });
        } catch (e) {}
    });

    // 🏁 Match end par client apne stats bhejta hai (shots/hits = accuracy,
    // coins = is match ke coins). Server leaderboard me mila deta hai.
    socket.on('matchStats', (stats) => {
        if (!players[socket.id] || players[socket.id].spectating || !stats || typeof stats !== 'object') return; // 👁 spectator ke stats nahi.
        const s = Math.max(0, parseInt(stats.shots, 10) || 0);
        const h = Math.max(0, parseInt(stats.hits, 10) || 0);
        players[socket.id].matchShots = s;
        players[socket.id].matchHits = Math.min(h, s);
        players[socket.id].matchCoins = Math.max(0, parseInt(stats.coins, 10) || 0);
        players[socket.id].matchStatsReported = true;
    });

    // 🖥️ SERVERS — panel khulne par fresh list maango.
    socket.on('requestServersList', () => {
        try { socket.emit('serversList', buildServersList()); } catch (e) {}
    });

    // 🌍 WWC — World Wide Chat message: sab online players ko bhejo,
    // history me rakho (aakhri 50). Rate limit: 700ms me ek message.
    socket.on('sendWWC', (data) => {
        const me = players[socket.id];
        if (!me || !data || typeof data !== 'object') return;
        const text = String(data.text || '').trim().slice(0, 500);
        if (!text) return;
        const now = Date.now();
        if (now - (me.lastWwcAt || 0) < 700) return;
        me.lastWwcAt = now;
        const msg = { id: 'w' + (++wwcMsgSeq), name: me.name || 'Player', playerId: me.playerId || '', text, time: now };
        wwcHistory.push(msg);
        if (wwcHistory.length > 50) wwcHistory.splice(0, wwcHistory.length - 50);
        io.emit('wwcMessage', msg);
    });

    // 📌 WWC PIN — koi bhi player kisi message ko pin kare, sab ko dikhe.
    // Ek waqt me ek pinned; naya pin purane ki jagah. Rate limit 1s.
    socket.on('pinWWC', (data) => {
        const me = players[socket.id];
        if (!me || !data || typeof data !== 'object') return;
        const now = Date.now();
        if (now - (me.lastWwcPinAt || 0) < 1000) return;
        me.lastWwcPinAt = now;
        const id = String(data.id || '');
        const msg = wwcHistory.find((m) => m.id === id);
        if (!msg) { socket.emit('wwcPinned', wwcPinnedMsg); return; } // purana message — current pinned wapis bhejo.
        wwcPinnedMsg = msg;
        io.emit('wwcPinned', wwcPinnedMsg);
    });
    socket.on('unpinWWC', () => {
        const me = players[socket.id];
        if (!me) return;
        const now = Date.now();
        if (now - (me.lastWwcPinAt || 0) < 1000) return;
        me.lastWwcPinAt = now;
        if (!wwcPinnedMsg) return;
        wwcPinnedMsg = null;
        io.emit('wwcPinned', null);
    });

    socket.on('disconnect', () => {
        console.log(`Player disconnected: ${socket.id}`);
        const playerName = players[socket.id] ? players[socket.id].name : 'Player';
        const discRegKey = players[socket.id] ? players[socket.id].regKey : '';
        releaseWorldCar(socket.id); // 🌍 Disconnect — shared release, car park rahegi.
        // 👥 Shared lobby se nikal jao (host tha to lobby dissolve).
        if (discRegKey) leaveLobbyGroup(discRegKey);
        delete players[socket.id];
        maybeResetWorldCarIfEmpty(); // 🌍 WorldX khali ho gaya to BMW home.
        
        // 🌟 Screenshot ke mutabiq left notification (Red color text ke liye)
        io.emit('playerLeftNotif', playerName);
        io.emit('playerDisconnect', socket.id);
        // 🌍 W.W.P — PERMANENT: gaya hua player registry se NAHI hat-ta,
        // sirf offline ho jata hai (list broadcast se online dot update hota hai).
        broadcastPlayersList();
        broadcastServersList();
        // 👥 Friends — iske friends ko online status update bhejo.
        if (discRegKey) notifyFriendsOf(discRegKey);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
});