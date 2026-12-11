// Project file (.pxs) and backup (.pxs-backup) formats. No DOM, no deps.
import { PixelImage } from './image.js';

export class PxsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PxsError';
  }
}

const MAX_SIZE = 256;
const CHUNK = 0x8000;

function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

function base64ToUint32(text, expectedBytes) {
  let bin;
  try {
    bin = atob(text);
  } catch {
    throw new PxsError('ข้อมูลภาพในไฟล์เสียหาย');
  }
  if (bin.length !== expectedBytes) throw new PxsError('ข้อมูลภาพในไฟล์เสียหาย');
  const out = new Uint32Array(expectedBytes / 4);
  const view = new Uint8Array(out.buffer);
  for (let i = 0; i < bin.length; i++) view[i] = bin.charCodeAt(i);
  return out;
}

function docToObject(doc) {
  return {
    format: 'pxs',
    version: 1,
    id: doc.id,
    name: doc.name,
    w: doc.w,
    h: doc.h,
    active: doc.active,
    layers: doc.layers.map((L) => ({
      id: L.id,
      name: L.name,
      visible: L.visible,
      locked: L.locked,
      opacity: L.opacity,
      data: bytesToBase64(new Uint8Array(L.img.data.buffer, L.img.data.byteOffset, L.img.data.byteLength)),
    })),
  };
}

function objectToDoc(o) {
  if (!o || typeof o !== 'object' || o.format !== 'pxs') {
    throw new PxsError('ไฟล์นี้ไม่ใช่งานของ Pixel Studio');
  }
  if (typeof o.version !== 'number' || o.version > 1) {
    throw new PxsError('ไฟล์นี้มาจากเวอร์ชันใหม่กว่า กรุณาอัปเดตแอป');
  }
  const { w, h } = o;
  const okSize = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_SIZE;
  if (!okSize(w) || !okSize(h)) throw new PxsError('ขนาดภาพต้องอยู่ระหว่าง 1 ถึง 256');
  if (!Array.isArray(o.layers) || o.layers.length === 0) throw new PxsError('ไฟล์นี้ไม่มีเลเยอร์');
  const layers = o.layers.map((L) => {
    if (!L || typeof L.data !== 'string') throw new PxsError('ข้อมูลภาพในไฟล์เสียหาย');
    const opacity = typeof L.opacity === 'number' && L.opacity >= 0 && L.opacity <= 1 ? L.opacity : 1;
    return {
      id: typeof L.id === 'string' ? L.id : crypto.randomUUID(),
      name: typeof L.name === 'string' ? L.name : '',
      visible: L.visible !== false,
      locked: L.locked === true,
      opacity,
      img: new PixelImage(w, h, base64ToUint32(L.data, w * h * 4)),
    };
  });
  const a = Number.isInteger(o.active) ? o.active : 0;
  return {
    id: typeof o.id === 'string' ? o.id : crypto.randomUUID(),
    name: typeof o.name === 'string' ? o.name : 'Untitled',
    w,
    h,
    layers,
    active: Math.max(0, Math.min(layers.length - 1, a)),
  };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new PxsError('ไฟล์นี้ไม่ใช่งานของ Pixel Studio');
  }
}

export function serializeDoc(doc) {
  return JSON.stringify(docToObject(doc));
}

export function parseJsonText(text) {
  return parseJson(text);
}

export function parseDoc(text) {
  return objectToDoc(parseJson(text));
}

export function serializeBackup(entries) {
  return JSON.stringify({
    format: 'pxs-backup',
    version: 1,
    createdAt: Date.now(),
    projects: entries.map((e) => ({ updatedAt: e.updatedAt, doc: docToObject(e.doc) })),
  });
}

export function parseBackup(text) {
  return parseBackupObject(parseJson(text));
}

export function parseDocObject(o) {
  return objectToDoc(o);
}

export function parseBackupObject(o) {
  if (!o || typeof o !== 'object' || o.format !== 'pxs-backup') {
    throw new PxsError('ไฟล์นี้ไม่ใช่ไฟล์สำรองของ Pixel Studio');
  }
  if (typeof o.version !== 'number' || o.version > 1) {
    throw new PxsError('ไฟล์นี้มาจากเวอร์ชันใหม่กว่า กรุณาอัปเดตแอป');
  }
  if (!Array.isArray(o.projects)) throw new PxsError('ไฟล์สำรองเสียหาย');
  const projects = [];
  const skipped = [];
  o.projects.forEach((p, index) => {
    try {
      if (!p || typeof p !== 'object' || typeof p.updatedAt !== 'number') throw new PxsError('ไฟล์สำรองเสียหาย');
      projects.push({ doc: objectToDoc(p.doc), updatedAt: p.updatedAt });
    } catch (e) {
      const name = p && p.doc && typeof p.doc.name === 'string' ? p.doc.name : '';
      skipped.push({ index, name, reason: e instanceof PxsError ? e.message : 'ไฟล์สำรองเสียหาย' });
    }
  });
  return { projects, skipped };
}
