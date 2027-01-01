// ============================================================
// Violet - smart plugs on your home network (no cloud)
//   Shelly Gen2+ (Plus/Pro/Gen3):  GET /rpc/Switch.Set?id=0&on=true
//   Shelly Gen1:                   GET /relay/0?turn=on
//   Tasmota:                       GET /cm?cmnd=Power1%20On
// Only addresses on your own network are allowed.
// ============================================================

/** Is this a home-network address? (private IPs, .local names, plain hostnames) */
function isLanHost(host) {
  const h = String(host || '').trim().toLowerCase();
  if (!h || /[/?#@\s]/.test(h)) return false;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)(?::\d+)?$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127); // last one: Tailscale
  }
  const name = h.replace(/:\d+$/, '');
  return /\.local$/.test(name) || /^[a-z0-9-]+$/.test(name); // "shelly-heat.local" or "heatmat"
}

/** The URL that switches a plug. */
function plugUrl(plug, on) {
  const host = String(plug.host || '').trim();
  if (!isLanHost(host)) throw new Error(`"${host || '(empty)'}" isn't an address on your home network.`);
  const ch = Math.max(0, Math.min(7, Math.round(Number(plug.channel) || 0)));
  if (plug.kind === 'shelly1') return `http://${host}/relay/${ch}?turn=${on ? 'on' : 'off'}`;
  if (plug.kind === 'tasmota') return `http://${host}/cm?cmnd=Power${ch + 1}%20${on ? 'On' : 'Off'}`;
  return `http://${host}/rpc/Switch.Set?id=${ch}&on=${on ? 'true' : 'false'}`; // Shelly Gen2+ (default)
}

/** Switch a plug. Resolves true, or throws with a plain reason. */
async function setPlug(plug, on, fetchImpl = fetch) {
  const url = plugUrl(plug, on);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 5000);
  try {
    const res = await fetchImpl(url, { signal: ctl.signal });
    if (res.status === 401) throw new Error('The plug wants a password. Turn off its login, or use a plug without one.');
    if (!res.ok) throw new Error(`The plug answered ${res.status}.`);
    return true;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('The plug didn\'t answer (is it on and on Wi-Fi?).');
    throw e;
  } finally { clearTimeout(t); }
}

module.exports = { setPlug, plugUrl, isLanHost };
