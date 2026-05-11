from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
import csv
import math
import os
import glob as glob_mod

app = FastAPI(title="Bangkok WebGIS")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET"],
    allow_headers=["*"],
)

DATA_DIR = "data_bkk"

# ── UTM Zone 47N → WGS84 (pure Python, no external deps) ─────────────────────
# Bangkok data uses WGS84 / UTM Zone 47N (EPSG:32647).
# Leaflet requires geographic WGS84 (EPSG:4326) in [lng, lat] order.

_a  = 6378137.0          # WGS84 semi-major axis
_e2 = 0.00669437999014   # WGS84 first eccentricity squared
_k0 = 0.9996             # UTM scale factor
_FE = 500000.0           # false easting
_ZONE47_CM = math.radians(99.0)  # central meridian of zone 47


def _utm47_to_wgs84(easting: float, northing: float):
    """Return (longitude, latitude) in decimal degrees from UTM Zone 47N."""
    x = easting - _FE
    y = northing  # northern hemisphere → false northing = 0

    e_prime2 = _e2 / (1.0 - _e2)
    M = y / _k0
    mu = M / (_a * (1 - _e2/4 - 3*_e2**2/64 - 5*_e2**3/256))

    e1 = (1 - math.sqrt(1 - _e2)) / (1 + math.sqrt(1 - _e2))
    phi1 = (mu
            + (3*e1/2 - 27*e1**3/32) * math.sin(2*mu)
            + (21*e1**2/16 - 55*e1**4/32) * math.sin(4*mu)
            + (151*e1**3/96) * math.sin(6*mu)
            + (1097*e1**4/512) * math.sin(8*mu))

    sin_phi1 = math.sin(phi1)
    cos_phi1 = math.cos(phi1)
    tan_phi1 = math.tan(phi1)

    N1 = _a / math.sqrt(1 - _e2 * sin_phi1**2)
    T1 = tan_phi1**2
    C1 = e_prime2 * cos_phi1**2
    R1 = _a * (1 - _e2) / (1 - _e2 * sin_phi1**2)**1.5
    D  = x / (N1 * _k0)

    lat = phi1 - (N1 * tan_phi1 / R1) * (
        D**2/2
        - (5 + 3*T1 + 10*C1 - 4*C1**2 - 9*e_prime2) * D**4/24
        + (61 + 90*T1 + 298*C1 + 45*T1**2 - 252*e_prime2 - 3*C1**2) * D**6/720
    )
    lon = _ZONE47_CM + (
        D
        - (1 + 2*T1 + C1) * D**3/6
        + (5 - 2*C1 + 28*T1 - 3*C1**2 + 8*e_prime2 + 24*T1**2) * D**5/120
    ) / cos_phi1

    return round(math.degrees(lon), 6), round(math.degrees(lat), 6)


def _reproject_coords(coords, reproject: bool):
    """Recursively reproject a GeoJSON coordinates structure."""
    if not coords:
        return coords
    if isinstance(coords[0], (int, float)):
        if reproject:
            return list(_utm47_to_wgs84(coords[0], coords[1]))
        return [round(coords[0], 5), round(coords[1], 5)]
    return [_reproject_coords(c, reproject) for c in coords]


# ── Helpers ───────────────────────────────────────────────────────────────────

def read_csv(path: str):
    rows = []
    with open(path, encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        for row in reader:
            for k, v in row.items():
                if v is None or str(v).strip() == "":
                    row[k] = None
                    continue
                try:
                    row[k] = int(v)
                except ValueError:
                    try:
                        row[k] = float(v)
                    except ValueError:
                        pass
            rows.append(row)
    return rows


def _is_utm(shp_path: str) -> bool:
    """Return True when the .prj indicates a projected (UTM) CRS."""
    prj = shp_path.replace(".shp", ".prj")
    if not os.path.exists(prj):
        return False
    txt = open(prj, errors="ignore").read().upper()
    return "PROJCS" in txt or "UTM" in txt or "TRANSVERSE_MERCATOR" in txt


def shapefile_to_geojson(shp_path: str, keep_fields=None, bbox=None):
    """Read a shapefile and return a GeoJSON FeatureCollection.

    Automatically reprojects from UTM Zone 47N to WGS84 when the .prj
    indicates a projected CRS.  ``bbox`` is in WGS84 degrees and is applied
    after reprojection.
    """
    try:
        import shapefile
    except ImportError:
        raise HTTPException(500, "pyshp not installed — run: pip install pyshp")

    reproject = _is_utm(shp_path)

    # Detect encoding from .cpg; fall back to cp874 (Thai Windows)
    cpg_path = shp_path.replace(".shp", ".cpg")
    enc = "cp874"
    if os.path.exists(cpg_path):
        hint = open(cpg_path, errors="ignore").read().strip().lower()
        if hint in ("utf-8", "utf8"):
            enc = "utf-8"

    try:
        sf = shapefile.Reader(shp_path, encoding=enc, encodingErrors="replace")
    except Exception as e:
        raise HTTPException(500, f"Cannot open shapefile: {shp_path} — {e}")

    field_names = [f[0] for f in sf.fields[1:]]

    features = []
    for sr in sf.iterShapeRecords():
        shp_obj = sr.shape
        try:
            geom = shp_obj.__geo_interface__
        except Exception:
            continue

        if not geom or "coordinates" not in geom:
            continue

        # Reproject coordinates
        geom = dict(geom)
        geom["coordinates"] = _reproject_coords(geom["coordinates"], reproject)

        # Bounding-box filter (in WGS84 after reprojection)
        if bbox:
            try:
                bx = shp_obj.bbox
                if reproject:
                    minx, miny = _utm47_to_wgs84(bx[0], bx[1])
                    maxx, maxy = _utm47_to_wgs84(bx[2], bx[3])
                else:
                    minx, miny, maxx, maxy = bx
                if maxx < bbox[0] or minx > bbox[2] or maxy < bbox[1] or miny > bbox[3]:
                    continue
            except Exception:
                pass

        # Build properties
        props = {}
        for name, val in zip(field_names, sr.record):
            if keep_fields and name not in keep_fields:
                continue
            if isinstance(val, bytes):
                val = val.decode(enc, errors="replace")
            elif isinstance(val, str):
                val = val.strip()
            props[name] = val

        features.append({"type": "Feature", "geometry": geom, "properties": props})

    return {"type": "FeatureCollection", "features": features}


# ── API endpoints ─────────────────────────────────────────────────────────────

@app.get("/api/bts")
async def get_bts():
    return read_csv(f"{DATA_DIR}/bts_station.csv")


@app.get("/api/mrt")
async def get_mrt():
    return read_csv(f"{DATA_DIR}/mrt_station.csv")


@app.get("/api/mrt-lines")
async def get_mrt_lines():
    return shapefile_to_geojson(f"{DATA_DIR}/mrt_line/mrt_line.shp")


@app.get("/api/districts")
async def get_districts():
    """Bangkok district (Amphoe) boundaries."""
    matches = glob_mod.glob(f"{DATA_DIR}/**/*_Amp.shp", recursive=True)
    if not matches:
        return {"type": "FeatureCollection", "features": []}
    return shapefile_to_geojson(matches[0])


@app.get("/api/lulc")
async def get_lulc():
    """Land use / land cover for Bangkok 2566."""
    shp = f"{DATA_DIR}/LULC/LU_BKK_2566.shp"
    return shapefile_to_geojson(
        shp,
        keep_fields={"LU_CODE", "LU_DES_EN", "LUL1_CODE", "LUL2_CODE", "Area_Rai"},
    )


@app.get("/api/roads")
async def get_roads():
    """Main roads clipped to Bangkok bounding box (already in WGS84)."""
    BKK_BBOX = (100.30, 13.40, 101.00, 14.00)
    return shapefile_to_geojson(
        f"{DATA_DIR}/thailand_road/THA_roads.shp",
        keep_fields={"F_CODE_DES", "RTT_DESCRI", "MED_DESCRI"},
        bbox=BKK_BBOX,
    )


@app.get("/api/stats")
async def get_stats():
    bts = read_csv(f"{DATA_DIR}/bts_station.csv")
    mrt = read_csv(f"{DATA_DIR}/mrt_station.csv")

    bts_by_line: dict = {}
    for s in bts:
        line = s.get("btsline") or ""
        bts_by_line[line] = bts_by_line.get(line, 0) + 1

    mrt_by_line: dict = {}
    for s in mrt:
        line = s.get("mrtline") or ""
        mrt_by_line[line] = mrt_by_line.get(line, 0) + 1

    return {
        "bts_total": len(bts),
        "mrt_total": len(mrt),
        "bts_by_line": bts_by_line,
        "mrt_by_line": mrt_by_line,
    }


# ── Static frontend — mount last ──────────────────────────────────────────────
app.mount("/", StaticFiles(directory="frontend", html=True), name="frontend")
