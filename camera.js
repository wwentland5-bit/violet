// ============================================================
// Violet - Bambu P1/A1 chamber camera: grab one photo.
//
// These printers have no RTSP stream. Instead they serve JPEG frames
// over TLS on port 6000 after an 80-byte sign-in:
//   uint32 LE 0x40 (size), uint32 LE 0x3000 (type), 0, 0,
//   "bblp" padded to 32 bytes, Access Code padded to 32 bytes.
// Each frame = 16-byte header (first 4 bytes: JPEG size, LE) + JPEG.
// The printer only serves ONE viewer at a time, so Violet grabs a
// single frame and hangs up (Bambu Studio's camera view can still work).
// ============================================================
const tls = require('tls');

/** The 80-byte sign-in packet. */
function authPacket(code, user = 'bblp') {
  const b = Buffer.alloc(80);
  b.writeUInt32LE(0x40, 0);
  b.writeUInt32LE(0x3000, 4);
  b.write(String(user).slice(0, 32), 16, 'ascii');
  b.write(String(code).slice(0, 32), 48, 'ascii');
  return b;
}

/**
 * Pull the first complete JPEG out of the bytes received so far.
 * Returns { jpeg } when one is complete, { need: true } to keep reading, or { error }.
 */
function readFrame(buf) {
  if (buf.length < 16) return { need: true };
  const size = buf.readUInt32LE(0);
  if (!size || size > 8 * 1024 * 1024) return { error: 'The camera sent something that isn\'t a photo.' };
  if (buf.length < 16 + size) return { need: true };
  const jpeg = buf.subarray(16, 16 + size);
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[size - 2] !== 0xff || jpeg[size - 1] !== 0xd9) return { error: 'The camera photo came through damaged.' };
  return { jpeg: Buffer.from(jpeg) };
}

/**
 * Grab one JPEG from the printer camera.
 * @param {{host: string, code: string, port?: number, timeoutMs?: number, connect?: Function}} o
 * @returns {Promise<Buffer>}
 */
function grabFrame({ host, code, port = 6000, timeoutMs = 12000, connect = tls.connect }) {
  return new Promise((resolve, reject) => {
    if (!host || !code) { reject(new Error('Set up the printer first (IP and Access Code).')); return; }
    let buf = Buffer.alloc(0), done = false;
    // Same reason as the printer connection: it uses its own self-signed certificate; the Access Code protects it.
    const sock = connect({ host, port, rejectUnauthorized: false, timeout: timeoutMs });
    const finish = (err, jpeg) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch { /* gone */ }
      if (err) reject(err); else resolve(jpeg);
    };
    const timer = setTimeout(() => finish(new Error('The printer camera didn\'t send a photo. Bambu Studio or Handy may be watching it (it only allows one viewer), or the camera is off.')), timeoutMs);
    sock.on('secureConnect', () => { try { sock.write(authPacket(code)); } catch (e) { finish(e); } });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      const r = readFrame(buf);
      if (r.jpeg) finish(null, r.jpeg);
      else if (r.error) finish(new Error(r.error));
    });
    sock.on('error', (e) => finish(new Error(/ECONNREFUSED/.test(e.message) ? 'The printer camera refused the connection. Check LAN Only Mode is on.' : /ETIMEDOUT|EHOSTUNREACH/.test(e.message) ? 'Can\'t reach the printer camera.' : e.message)));
    sock.on('close', () => finish(new Error('The printer camera hung up without a photo. Check the Access Code (it changes when LAN Only Mode is turned off and on).')));
  });
}

module.exports = { grabFrame, authPacket, readFrame };
