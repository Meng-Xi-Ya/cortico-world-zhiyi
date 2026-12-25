import { el, wrap as block } from './dom.js';
import { btn, input, label } from './library-controls.js';

const avatarSize = 128,
  avatarLimit = 4 * 1024 * 1024,
  avatarPrefix = 'data:image/png;base64,';
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
export function rasterInfo(bytes) {
  const n = bytes.length;
  if (n > avatarLimit) return null;
  if (
    n >= 33 &&
    pngSignature.every((b, i) => bytes[i] === b) &&
    bytes[8] === 0 &&
    bytes[9] === 0 &&
    bytes[10] === 0 &&
    bytes[11] === 13 &&
    bytes[12] === 73 &&
    bytes[13] === 72 &&
    bytes[14] === 68 &&
    bytes[15] === 82
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, n);
    return { mime: 'image/png', width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (n < 4 || bytes[0] !== 255 || bytes[1] !== 216) return null;
  const frames = new Set([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207]);
  let i = 2;
  while (i < n) {
    if (bytes[i++] !== 255) return null;
    while (bytes[i] === 255) i++;
    const marker = bytes[i++];
    if (marker === 218 || marker === 217 || marker === 0 || i + 2 > n) return null;
    if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
    const length = bytes[i] * 256 + bytes[i + 1];
    if (length < 2 || i + length > n) return null;
    if (frames.has(marker))
      return length >= 8
        ? {
            mime: 'image/jpeg',
            width: bytes[i + 5] * 256 + bytes[i + 6],
            height: bytes[i + 3] * 256 + bytes[i + 4],
          }
        : null;
    i += length;
  }
  return null;
}
export function readAvatar(preferences, subject) {
  const value = preferences.read(`avatar.${subject}`);
  if (typeof value !== 'string' || value.length > 120000 || !value.startsWith(avatarPrefix)) return '';
  const binary = value.slice(avatarPrefix.length);
  // Validate canonical 128×128 PNG header and reject any URL syntax or non-image payload.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(binary) || binary.length % 4 || binary.length < 44) return '';
  try {
    const header = Uint8Array.from(atob(binary.slice(0, 44)), (s) => s.charCodeAt(0)),
      info = rasterInfo(header);
    return info?.mime === 'image/png' && info.width === avatarSize && info.height === avatarSize ? value : '';
  } catch {
    // An invalid stored payload should not prevent the default avatar from rendering.
    return '';
  }
}
async function encodeAvatar(file) {
  if (!file || file.size > avatarLimit) throw Error('请选择不超过 4 MB 的 PNG 或 JPEG 图片。');
  const bytes = new Uint8Array(await file.arrayBuffer()),
    info = rasterInfo(bytes);
  if (
    !info?.width ||
    !info.height ||
    info.width > 4096 ||
    info.height > 4096 ||
    info.width * info.height > 12000000
  )
    throw Error('仅接受尺寸合适的 PNG 或 JPEG 图片（边长最多 4096 像素，总像素不超过 1200 万）。');
  let image;
  try {
    image = await createImageBitmap(new Blob([bytes], { type: info.mime }));
  } catch {
    throw Error('无法读取这张图片，请尝试其他本地图片。');
  }
  try {
    const canvas = el('canvas');
    canvas.width = canvas.height = avatarSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error('当前面板无法处理图片。');
    const edge = Math.min(image.width, image.height);
    ctx.drawImage(
      image,
      (image.width - edge) / 2,
      (image.height - edge) / 2,
      edge,
      edge,
      0,
      0,
      avatarSize,
      avatarSize
    );
    const result = canvas.toDataURL('image/png');
    if (!result.startsWith(avatarPrefix) || result.length > 120000) throw Error('图片无法转换为本地头像。');
    return result;
  } finally {
    image.close();
  }
}
export function avatarEditor(preferences, subject, onChange = () => {}, inactive = () => false) {
  const area = block('sl-avatar'),
    preview = block('sl-avatar-preview'),
    status = el('p', 'sl-sub');
  status.setAttribute('role', 'status');
  const upload = input('file');
  upload.removeAttribute('placeholder');
  upload.accept = 'image/png,image/jpeg,.png,.jpg,.jpeg';
  const clear = btn('移除本地头像', () => {
    const saved = preferences.write(`avatar.${subject}`, null);
    draw();
    onChange();
    status.textContent = saved ? '已移除本地头像。' : '已在当前面板移除头像，未能更新设备存储。';
  });
  const describe = el(
    'p',
    'sl-sub',
    '仅在当前设备和档案显示。请选择本地 PNG 或 JPEG（最多 4 MB），不上传，也不随档案导出。'
  );
  let processing = false;
  function draw() {
    const url = readAvatar(preferences, subject);
    if (url) {
      const img = el('img');
      img.alt = '';
      img.src = url;
      preview.replaceChildren(img);
    } else preview.replaceChildren(el('span', '', subject === 'owner' ? '你' : '我'));
    upload.disabled = processing;
    clear.disabled = processing || !url;
    clear.dataset.avatarDisabled = String(clear.disabled);
    upload.dataset.avatarDisabled = String(upload.disabled);
  }
  upload.onchange = async () => {
    const file = upload.files?.item(0);
    upload.value = '';
    if (!file || processing) return;
    processing = true;
    draw();
    status.textContent = '正在处理本地图片…';
    try {
      const png = await encodeAvatar(file);
      if (inactive() || !area.isConnected) return;
      const saved = preferences.write(`avatar.${subject}`, png);
      onChange();
      status.textContent = saved ? '已保存本地头像。' : '设备存储不可用，头像仅在当前面板显示。';
    } catch (e) {
      if (!inactive()) status.textContent = String(e.message || e);
    } finally {
      processing = false;
      if (!inactive()) draw();
    }
  };
  area.append(
    preview,
    block(
      'sl-avatar-fields',
      el('h4', 'sl-h', subject === 'owner' ? '主人核心头像' : '自身核心头像'),
      describe,
      label('选择本地头像', upload),
      clear,
      status
    )
  );
  draw();
  return area;
}
