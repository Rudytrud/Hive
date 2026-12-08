"""Cut the six glass cells out of the hero artwork into separate transparent images.

Usage: python3 -I scripts/cut_cells.py apps/web/public/hero-cells.jpg apps/web/public/cells apps/web/lib/cells.json
Outlines were traced by hand on a 1848x1564 frame. Where a neighbour overlaps a cell, the outline follows
the visible edge, so that corner is missing once the cell stands alone (accepted trade-off).
"""
import json, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

src, out_dir, meta_path = sys.argv[1:4]
im = Image.open(src).convert("RGB")
W, H = im.size
CELLS = {
    "hive":     [(640,675),(900,535),(1140,635),(1158,700),(1145,905),(1000,985),(880,1052),(840,1052),(610,965),(598,880),(615,760)],
    "trading":  [(830,235),(1050,130),(1272,205),(1302,300),(1290,348),(1040,486),(1010,487),(905,456),(798,395),(805,330)],
    "fees":     [(1040,488),(1290,350),(1545,440),(1578,520),(1562,725),(1310,852),(1290,850),(1282,790),(1158,722),(1140,637),(1022,582),(1030,520)],
    "treasury": [(905,1012),(1000,987),(1145,907),(1152,800),(1210,790),(1300,858),(1455,900),(1490,985),(1482,1210),(1200,1402),(1175,1397),(905,1217),(898,1090)],
    "buybacks": [(390,1110),(620,987),(840,1052),(880,1056),(900,1090),(895,1200),(900,1282),(640,1402),(600,1397),(380,1312),(355,1227),(360,1180)],
    "burns":    [(155,800),(390,690),(605,777),(598,880),(610,965),(620,985),(390,1110),(355,1190),(345,1232),(130,1112),(98,1012)],
    "open":     [(440,480),(705,368),(800,400),(908,458),(905,532),(640,675),(618,757),(590,747),(405,692),(400,640)],
}
ORDER = ["hive", "trading", "fees", "treasury", "buybacks", "burns", "open"]
cx, cy = 880, 790  # centre of the honey cell: pieces fly out from here
meta = []
for key in ORDER:
    pts = CELLS[key]
    mask = Image.new("L", (W, H), 0)
    ImageDraw.Draw(mask).polygon(pts, fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(5))          # soft edge instead of a hard cut
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    pad = 14
    box = (max(0, min(xs) - pad), max(0, min(ys) - pad), min(W, max(xs) + pad), min(H, max(ys) + pad))
    piece = im.crop(box).convert("RGBA"); piece.putalpha(mask.crop(box))
    piece.save(f"{out_dir}/{key}.webp", quality=90, method=6)
    mx, my = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    vx, vy = mx - cx, my - cy
    n = max(1.0, (vx * vx + vy * vy) ** 0.5)
    meta.append({
        "id": key,
        "left": round(box[0] / W * 100, 3), "top": round(box[1] / H * 100, 3),
        "width": round((box[2] - box[0]) / W * 100, 3), "height": round((box[3] - box[1]) / H * 100, 3),
        "dx": 0 if key == "hive" else round(vx / n, 3), "dy": 0 if key == "hive" else round(vy / n, 3),
        "w": box[2] - box[0], "h": box[3] - box[1],
    })
json.dump(meta, open(meta_path, "w"), indent=2)
print("cut", len(meta), "cells")
