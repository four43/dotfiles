# CoACD worker for collide.mjs: reads {"parts": {name: {"vertices": [x,y,z,...], "faces": [a,b,c,...]}}, "threshold",
# "max_hulls", "max_hull_verts"} as JSON on stdin and writes {name: [[x,y,z,...] per convex hull]} as JSON on stdout.
# Run through the skill's venv: .venv/bin/python scripts/collide.py (collide.mjs does this).
import json
import sys

import coacd
import numpy as np


def main() -> None:
    req = json.load(sys.stdin)
    coacd.set_log_level("error")
    out = {}
    for name, part in req["parts"].items():
        verts = np.asarray(part["vertices"], dtype=np.float64).reshape(-1, 3)
        faces = np.asarray(part["faces"], dtype=np.int64).reshape(-1, 3)
        hulls = coacd.run_coacd(
            coacd.Mesh(verts, faces),
            threshold=req.get("threshold", 0.05),
            max_convex_hull=req.get("max_hulls", -1),
            max_ch_vertex=req.get("max_hull_verts", 64),
            preprocess_mode="auto",
            decimate=True,  # max_ch_vertex only applies when decimating; physics wants small hulls
            seed=0,
        )
        out[name] = [np.asarray(v, dtype=np.float64).round(4).ravel().tolist() for v, _ in hulls]
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
