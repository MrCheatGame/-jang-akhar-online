#!/usr/bin/env python3
"""مدل SU-57 را برای بازی سبک می‌کند: ~۵۰۰ هزار مثلث + ۳ بافت JPEG  →  حدود ۳۰ تا ۴۰ هزار مثلث با رنگ رأس (بدون بافت).
روش: خوشه‌بندی رأس‌ها روی شبکهٔ سه‌بعدی (جدا برای رو/زیر و چپ/راست) + موقعیت بهینه با خطای مربعی (QEM) برای هر خوشه.
اجرا:  python3 tools/make-su57.py <su57.glb> dist/models/su57.glb [N]"""
import sys, json, struct, io
import numpy as np
from PIL import Image

src, dst = sys.argv[1], sys.argv[2]
N = int(sys.argv[3]) if len(sys.argv) > 3 else 120    # تعداد خانه‌ها در طولانی‌ترین بُعد

d = open(src, 'rb').read()
jl = struct.unpack('<I', d[12:16])[0]; J = json.loads(d[20:20 + jl]); off = 20 + jl + 8
BIN = d[off:]
def acc(i):
    a = J['accessors'][i]; bv = J['bufferViews'][a['bufferView']]
    ct = {5126: np.float32, 5125: np.uint32, 5123: np.uint16}[a['componentType']]; n = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[a['type']]
    o = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    return np.frombuffer(BIN, ct, a['count'] * n, o).reshape(-1, n) if n > 1 else np.frombuffer(BIN, ct, a['count'], o)
p = J['meshes'][0]['primitives'][0]; at = p['attributes']
P = acc(at['POSITION']).astype(np.float64); NR = acc(at['NORMAL']).astype(np.float64); UV = acc(at['TEXCOORD_0']).astype(np.float64); IDX = acc(p['indices']).astype(np.int64).reshape(-1, 3)
print('اصلی: رأس', len(P), 'مثلث', len(IDX))

# رنگ هر رأس از بافت رنگ پایه
bv = J['bufferViews'][J['images'][J['textures'][J['materials'][0]['pbrMetallicRoughness']['baseColorTexture']['index']]['source']]['bufferView']]
img = Image.open(io.BytesIO(BIN[bv['byteOffset']:bv['byteOffset'] + bv['byteLength']])).convert('RGB'); W, H = img.size; T = np.asarray(img).astype(np.float64)
def sample(uv):
    x = np.clip(uv[:, 0] % 1.0, 0, 1) * (W - 1); y = np.clip(uv[:, 1] % 1.0, 0, 1) * (H - 1)
    x0 = np.floor(x).astype(int); y0 = np.floor(y).astype(int); x1 = np.minimum(x0 + 1, W - 1); y1 = np.minimum(y0 + 1, H - 1); fx = (x - x0)[:, None]; fy = (y - y0)[:, None]
    return (T[y0, x0] * (1 - fx) * (1 - fy) + T[y0, x1] * fx * (1 - fy) + T[y1, x0] * (1 - fx) * fy + T[y1, x1] * fx * fy)
C = sample(UV)

# چهارگوشهٔ هر رأس (از مثلث‌های اطراف، با وزن مساحت)
v0, v1, v2 = P[IDX[:, 0]], P[IDX[:, 1]], P[IDX[:, 2]]
fn = np.cross(v1 - v0, v2 - v0); area = np.linalg.norm(fn, axis=1) + 1e-30; fn = fn / area[:, None]; area = area / 2
fd = -(fn * v0).sum(1)
pl = np.concatenate([fn, fd[:, None]], 1)                      # (n,4)
Qf = np.einsum('ni,nj->nij', pl, pl) * area[:, None, None]       # (n,4,4)
Qv = np.zeros((len(P), 4, 4))
for k in range(3): np.add.at(Qv, IDX[:, k], Qf)

mn, mx = P.min(0), P.max(0); cell = (mx - mn).max() / N
g = np.floor((P - mn) / cell).astype(np.int64)
# رو/زیر و چپ/راست جدا بمانند تا بال‌های نازک ورقه نشوند
oct_ = (NR[:, 1] > 0).astype(np.int64) * 2 + (NR[:, 0] > 0).astype(np.int64)
key = ((g[:, 0] * 4096 + g[:, 1]) * 4096 + g[:, 2]) * 4 + oct_
uk, inv = np.unique(key, return_inverse=True); M = len(uk)
cnt = np.bincount(inv, minlength=M).astype(np.float64)
cen = np.stack([np.bincount(inv, P[:, i], M) for i in range(3)], 1) / cnt[:, None]
Qc = np.zeros((M, 4, 4)); 
for i in range(4):
    for j in range(i, 4):
        Qc[:, i, j] = np.bincount(inv, Qv[:, i, j], M); Qc[:, j, i] = Qc[:, i, j]
A = Qc[:, :3, :3]; b = -Qc[:, :3, 3]
lam = (np.trace(A, axis1=1, axis2=2) / 3 * 0.02 + 1e-12)[:, None, None]
Ar = A + lam * np.eye(3); br = b + (lam[:, :, 0] * cen)
pos = np.linalg.solve(Ar, br[:, :, None])[:, :, 0]
# موقعیت بهینه نباید از خانه‌اش بیرون بزند
lo = mn + (g[np.unique(key, return_index=True)[1]] - 0.75) * cell; hi = lo + 2.5 * cell
pos = np.clip(pos, lo, hi)
nrm = np.stack([np.bincount(inv, NR[:, i], M) for i in range(3)], 1); nrm /= (np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-12)
col = np.stack([np.bincount(inv, C[:, i], M) for i in range(3)], 1) / cnt[:, None]

tri = inv[IDX]
ok = (tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 0] != tri[:, 2]); tri = tri[ok]
s = np.sort(tri, axis=1); _, first = np.unique(s, axis=0, return_index=True); tri = tri[np.sort(first)]
used = np.unique(tri); remap = -np.ones(M, np.int64); remap[used] = np.arange(len(used)); tri = remap[tri]
pos, nrm, col = pos[used], nrm[used], col[used]
print('بعد از ساده‌سازی: رأس', len(pos), 'مثلث', len(tri), '(N=%d)' % N)

# مرکز: بدنه روی مبدأ؛ طول = ۱ (محور z)، رو به +z
ctr = np.array([(pos[:, 0].min() + pos[:, 0].max()) / 2, pos[:, 1].min(), (pos[:, 2].min() + pos[:, 2].max()) / 2])
pos = pos - ctr

def pad(b): return b + b' ' * ((4 - len(b) % 4) % 4)
pos32 = pos.astype('<f4'); nrm32 = nrm.astype('<f4'); col8 = np.clip(np.round(col), 0, 255).astype('u1'); col8 = np.concatenate([col8, np.zeros((len(col8), 1), 'u1')], 1)[:, :3]
idx_t = '<u2' if len(pos) < 65535 else '<u4'; idx = tri.astype(idx_t).reshape(-1)
parts = []; views = []; o = 0
def add(buf, target):
    global o
    buf = bytes(buf); buf += b'\0' * ((4 - len(buf) % 4) % 4); views.append({'buffer': 0, 'byteOffset': o, 'byteLength': len(buf), 'target': target}); parts.append(buf); o += len(buf)
add(idx.tobytes(), 34963); add(pos32.tobytes(), 34962); add(nrm32.tobytes(), 34962)
colbuf = col8.tobytes(); add(colbuf, 34962)
accs = [{'bufferView': 0, 'componentType': 5123 if idx_t == '<u2' else 5125, 'count': int(idx.size), 'type': 'SCALAR', 'min': [int(idx.min())], 'max': [int(idx.max())]},
        {'bufferView': 1, 'componentType': 5126, 'count': len(pos), 'type': 'VEC3', 'min': pos32.min(0).tolist(), 'max': pos32.max(0).tolist()},
        {'bufferView': 2, 'componentType': 5126, 'count': len(pos), 'type': 'VEC3'},
        {'bufferView': 3, 'componentType': 5121, 'normalized': True, 'count': len(pos), 'type': 'VEC3'}]
gj = {'asset': {'version': '2.0', 'generator': 'make-su57.py'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0, 'name': 'SU57'}],
      'meshes': [{'primitives': [{'attributes': {'POSITION': 1, 'NORMAL': 2, 'COLOR_0': 3}, 'indices': 0, 'material': 0}]}],
      'materials': [{'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.35, 'roughnessFactor': 0.55}, 'doubleSided': True}],
      'accessors': accs, 'bufferViews': views, 'buffers': [{'byteLength': o}]}
js = pad(json.dumps(gj, separators=(',', ':')).encode()); bin_ = b''.join(parts)
out = struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(js) + 8 + len(bin_)) + struct.pack('<I4s', len(js), b'JSON') + js + struct.pack('<I4s', len(bin_), b'BIN\0') + bin_
open(dst, 'wb').write(out); print('نوشته شد', dst, round(len(out) / 1024), 'KB', 'ابعاد', (pos.max(0) - pos.min(0)).round(3).tolist())
