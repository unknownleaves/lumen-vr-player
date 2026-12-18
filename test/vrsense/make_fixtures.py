"""Builds the test frames for vrsense: real VR projections via FFmpeg's v360 filter, a real stereo pair,
and ordinary videos that must stay 2D. Output: small 8-bit grey PGM files at the size the player samples."""
import cv2, numpy as np, subprocess, os, sys
SK = '/usr/local/lib/python3.13/dist-packages/skimage/data/'
CN = '/usr/local/lib/python3.13/dist-packages/sklearn/datasets/images/china.jpg'
OUT = os.path.dirname(os.path.abspath(__file__)); TMP = '/tmp/vrfix'; os.makedirs(TMP, exist_ok=True)
def rd(p): return cv2.imread(p, cv2.IMREAD_COLOR)
def sq(im, s=512):
    h, w = im.shape[:2]; m = min(h, w); y, x = (h - m) // 2, (w - m) // 2
    return cv2.resize(im[y:y+m, x:x+m], (s, s), interpolation=cv2.INTER_AREA)
china, astro, coffee, cat, rocket = rd(CN), rd(SK+'astronaut.png'), rd(SK+'coffee.png'), rd(SK+'chelsea.png'), rd(SK+'rocket.jpg')
motoL, motoR = rd(SK+'motorcycle_left.png'), rd(SK+'motorcycle_right.png')
# cube faces, ffmpeg c3x2 order r l u d f b
faces = [sq(astro), sq(coffee), sq(rocket), sq(cat), sq(china), sq(motoL)]
cube = np.vstack([np.hstack(faces[:3]), np.hstack(faces[3:])]); cv2.imwrite(TMP+'/cube.png', cube)
def v360(out, args):
    subprocess.run(['ffmpeg','-y','-loglevel','error','-i',TMP+'/cube.png','-vf','v360=c3x2:'+args, TMP+'/'+out], check=True)
    return rd(TMP+'/'+out)
eq = v360('eq.png', 'e:w=2048:h=1024')
eqR = v360('eqR.png', 'e:w=2048:h=1024:yaw=2')
he = v360('he.png', 'hequirect:w=1024:h=1024')
heR = v360('heR.png', 'hequirect:w=1024:h=1024:yaw=2')
fe = v360('fe.png', 'fisheye:w=1024:h=1024:h_fov=180:v_fov=180')
feR = v360('feR.png', 'fisheye:w=1024:h=1024:h_fov=180:v_fov=180:yaw=2')
def circle(im):   # real fisheye footage: picture inside the lens circle, black corners
    h, w = im.shape[:2]; m = np.zeros((h, w), np.uint8); cv2.circle(m, (w // 2, h // 2), min(w, h) // 2 - 2, 255, -1)
    return cv2.bitwise_and(im, im, mask=m)
fe, feR = circle(fe), circle(feR)
def fit(im, w, h): return cv2.resize(im, (w, h), interpolation=cv2.INTER_AREA)
def letterbox(im, W, H, ar):
    c = np.zeros((H, W, 3), np.uint8); h = int(W / ar); y = (H - h) // 2; c[y:y+h] = fit(im, W, h); return c
cases = {
  'flat_16x9': fit(china, 1920, 1080),
  'flat_2x1_film': fit(china[40:360], 2048, 1024),
  'flat_square': fit(sq(coffee), 1080, 1080),
  'flat_letterbox': letterbox(china, 1920, 1080, 2.39),
  'flat_splitscreen': np.hstack([fit(china, 960, 1080), fit(astro, 960, 1080)]),
  'flat3d_half_sbs': np.hstack([fit(motoL, 960, 1080), fit(motoR, 960, 1080)]),
  'flat3d_full_tb': np.vstack([fit(motoL, 1920, 1080), fit(motoR, 1920, 1080)]),
  'vr360_mono': eq,
  'vr360_tb': np.vstack([eq, eqR]),
  'vr360_sbs': np.hstack([eq, eqR]),
  'vr180_sbs': np.hstack([he, heR]),
  'vr180_mono': he,
  'fisheye_sbs': np.hstack([fe, feR]),
}
def sense(w, h):   # same rule as senseSize() in src/vrsense.js
    s = min(1, 256 / max(w, h)); return max(32, round(w * s)), max(32, round(h * s))
for name, im in cases.items():
    h, w = im.shape[:2]; sw, sh = sense(w, h)
    g = cv2.cvtColor(cv2.resize(im, (sw, sh), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
    cv2.imwrite(f'{OUT}/{name}.pgm', g)
    if '--preview' in sys.argv: cv2.imwrite(f'{TMP}/{name}.jpg', fit(im, 512, int(512*h/w)))
print('wrote', len(cases))
