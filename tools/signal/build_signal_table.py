"""Builds web/data/signal-table.json: 3GPP TR 38.811 excess path loss per elevation.

The site computes free-space path loss itself from each satellite's real slant range.
Everything that depends on elevation beyond that comes from OpenNTN (TR 38.811 channel
models for NVIDIA Sionna), evaluated here once per degree from 10 to 90 deg:
  - gasDb:    atmospheric gas attenuation (ITU-R P.676-10 Annex 2 / sin(el))
  - scintDb:  tropospheric scintillation (Table 6.6.6.2.1-1)
  - clutterDb: clutter loss of an NLOS link (suburban Ka downlink table)
  - pLos:     probability the link is line of sight (Table 6.6.1-1, suburban)
  - refFsplDb: OpenNTN's free-space path loss at refHeightKm, used by the JS tests to
               check the site's own FSPL against OpenNTN.

Usage (CI, Linux, CPU torch):
  python tools/signal/build_signal_table.py --out web/data/signal-table.json
  python tools/signal/build_signal_table.py --check web/data/signal-table.json
"""
import argparse
import json
import sys
from importlib import metadata

import torch
import openntn
from openntn import PanelArray, SubUrbanScenario
from openntn.utils import gen_single_sector_topology

FREQ_HZ = 20e9          # TR 38.811 Ka-band downlink reference (scintillation table is for 20 GHz)
REF_HEIGHT_M = 550e3    # reference satellite height for refFsplDb only
LATITUDE_DEG = 47.76    # UW Bothell
ELEVATIONS = range(10, 91)
TOLERANCE_DB = 0.01


def array():
    return PanelArray(num_rows_per_panel=1, num_cols_per_panel=1, polarization="single",
                      polarization_type="V", antenna_pattern="omni", carrier_frequency=FREQ_HZ,
                      precision="double", device="cpu")


def row(el):
    scen = SubUrbanScenario(carrier_frequency=FREQ_HZ, ut_array=array(), bs_array=array(),
                            direction="downlink", elevation_angle=float(el),
                            enable_shadow_fading=False, doppler_enabled=False,
                            precision="double", device="cpu")
    topo = gen_single_sector_topology(batch_size=1, num_ut=1, scenario="sur",
                                      bs_height=REF_HEIGHT_M, elevation_angle=float(el),
                                      precision="double", device="cpu")
    ut_loc, bs_loc, ut_ori, bs_ori, ut_vel, in_state = topo
    # Forced NLOS so that basic path loss = FSPL + clutter; the clutter is the difference.
    scen.set_topology(ut_loc, bs_loc, ut_ori, bs_ori, ut_vel, in_state, los=False,
                      latitude=LATITUDE_DEG)
    v = lambda t: float(t.reshape(-1)[0])
    fspl = v(scen.free_space_pathloss)
    return {
        "el": el,
        "gasDb": round(v(scen.gas_pathloss), 4),
        "scintDb": round(v(scen.scintillation_pathloss), 4),
        "clutterDb": round(v(scen.basic_pathloss) - fspl, 4),
        "pLos": round(v(scen.los_probability), 4),
        "refFsplDb": round(fspl, 4),
    }


def build():
    versions = {p: metadata.version(p) for p in ("openntn", "sionna", "torch")}
    return {
        "model": "3GPP TR 38.811 via OpenNTN (NVIDIA Sionna)",
        "scenario": "suburban", "direction": "downlink", "band": "Ka",
        "freqHz": FREQ_HZ, "refHeightKm": REF_HEIGHT_M / 1e3, "latitudeDeg": LATITUDE_DEG,
        "versions": versions,
        "rows": [row(el) for el in ELEVATIONS],
    }


def check(path, table):
    old = json.load(open(path))
    bad = []
    for a, b in zip(old["rows"], table["rows"]):
        for k in ("gasDb", "scintDb", "clutterDb", "pLos", "refFsplDb"):
            if abs(a[k] - b[k]) > TOLERANCE_DB:
                bad.append((a["el"], k, a[k], b[k]))
    if len(old["rows"]) != len(table["rows"]):
        bad.append(("rows", len(old["rows"]), len(table["rows"])))
    for b in bad[:20]:
        print("MISMATCH", b)
    print(f"checked {len(table['rows'])} rows against {path}: {'FAIL' if bad else 'OK'}")
    return not bad


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out")
    ap.add_argument("--check")
    args = ap.parse_args()
    table = build()
    print(json.dumps(table["versions"]), "rows", len(table["rows"]))
    for r in table["rows"][::10]:
        print(r)
    if args.out:
        with open(args.out, "w") as f:
            json.dump(table, f, indent=1)
        print("wrote", args.out)
    if args.check and not check(args.check, table):
        sys.exit(1)
