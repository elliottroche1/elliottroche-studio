// Makes a time-limited, signed link to one file in the reader's own private bucket
// (AWS Signature Version 4, query-string form — the scheme Cloudflare R2 uses).
// The keys never leave the device: the signature is computed here, in the browser.
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const uri = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(msg));
}

export async function presignPath({ origin, path, id, secret, region = 'auto', method = 'GET', expires = 3600, now = new Date() }) {
  const host = new URL(origin).host;
  const amz = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = amz.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const query = [['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'], ['X-Amz-Credential', `${id}/${scope}`], ['X-Amz-Date', amz], ['X-Amz-Expires', String(expires)], ['X-Amz-SignedHeaders', 'host']]
    .map(([k, v]) => `${uri(k)}=${uri(v)}`).sort().join('&');
  const canonical = [method, path, query, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amz, scope, hex(await crypto.subtle.digest('SHA-256', enc.encode(canonical)))].join('\n');
  let k = await hmac(enc.encode('AWS4' + secret), day);
  for (const part of [region, 's3', 'aws4_request']) k = await hmac(k, part);
  return `${new URL(origin).origin}${path}?${query}&X-Amz-Signature=${hex(await hmac(k, toSign))}`;
}

// endpoint: https://<account-id>.r2.cloudflarestorage.com   bucket and key: plain names
export function presign({ endpoint, bucket, key, ...rest }) {
  const path = '/' + uri(bucket) + '/' + key.split('/').map(uri).join('/');
  return presignPath({ origin: endpoint, path, ...rest });
}
