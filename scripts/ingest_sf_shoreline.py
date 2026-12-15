"""Extract a native-resolution Embarcadero window from NOAA's coastal DEM.

Prerequisites: NumPy, tifffile, and imagecodecs. Run with an output directory.
This raster provides terrain elevations for screening and visualization.
"""

import argparse
import hashlib
import io
import json
import math
from pathlib import Path
from urllib.request import Request, urlopen

import numpy as np
from tifffile import TiffFile

RASTER = "https://coast.noaa.gov/slrdata/DEMs/CA/CA_SFBay_GCS_3m_NAVDm.tif"
CATALOG = (
    "https://catalog.data.gov/dataset/"
    "noaa-office-for-coastal-management-coastal-inundation-digital-elevation-model-ca-san-franc"
)
# Window around the Ferry Building and adjacent Embarcadero shoreline.
BOUNDS = (-122.3965, 37.7938, -122.3898, 37.7995)
# NOAA InPort item 79990 defines ocean-connected water as this class.
OPEN_WATER = -99.0


class RangeFile(io.RawIOBase):
    """Read byte ranges without transferring the entire GeoTIFF."""

    name = "CA_SFBay_GCS_3m_NAVDm.tif"

    def __init__(self):
        request = Request(RASTER, method="HEAD")
        with urlopen(request, timeout=20) as response:
            self.size = int(response.headers["Content-Length"])
            self.etag = response.headers["ETag"]
            self.last_modified = response.headers["Last-Modified"]
        self.position = 0
        self.bytes_read = 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.position

    def seek(self, offset, whence=io.SEEK_SET):
        origin = {io.SEEK_SET: 0, io.SEEK_CUR: self.position, io.SEEK_END: self.size}[whence]
        position = origin + offset
        if position < 0:
            raise ValueError("Negative range position")
        self.position = position
        return self.position

    def readinto(self, buffer):
        length = min(len(buffer), self.size - self.position)
        if length <= 0:
            return 0
        end = self.position + length - 1
        request = Request(RASTER, headers={
            "Range": f"bytes={self.position}-{end}",
            "If-Match": self.etag,
        })
        with urlopen(request, timeout=25) as response:
            expected = f"bytes {self.position}-{end}/{self.size}"
            if response.status != 206 or response.headers.get("Content-Range") != expected:
                raise ValueError("NOAA server did not return the requested GeoTIFF range")
            if response.headers["ETag"] != self.etag:
                raise ValueError("NOAA source changed while reading")
            raw = response.read(length)
        if len(raw) != length:
            raise ValueError("Incomplete GeoTIFF range")
        buffer[:length] = raw
        self.position += length
        self.bytes_read += length
        return length


def extract(path, web_assets=None):
    remote = RangeFile()
    with io.BufferedReader(remote, buffer_size=64 * 1024) as stream, TiffFile(stream) as tiff:
        page = tiff.pages[0]
        if not page.is_tiled or page.dtype != np.dtype("float32"):
            raise ValueError("Expected a tiled float32 elevation grid")
        keys = page.geotiff_tags
        if not keys["GeogCitationGeoKey"].startswith("GCS Name = NAD83(2011)|"):
            raise ValueError("Unexpected NOAA raster coordinate reference")
        if int(keys["GTRasterTypeGeoKey"]) != 1:
            raise ValueError("Expected cell-area registration")
        i, j, k, x0, y0, z0 = keys["ModelTiepoint"]
        dx, dy, _ = keys["ModelPixelScale"]
        if (i, j, k, z0) != (0, 0, 0, 0) or min(dx, dy) <= 0:
            raise ValueError("Unexpected raster registration")

        west, south, east, north = BOUNDS
        c0 = math.floor((west - x0) / dx)
        c1 = math.ceil((east - x0) / dx)
        r0 = math.floor((y0 - north) / dy)
        r1 = math.ceil((y0 - south) / dy)
        if not (0 <= r0 < r1 <= page.imagelength and 0 <= c0 < c1 <= page.imagewidth):
            raise ValueError("Requested window falls outside the NOAA raster")
        tile_rows, tile_cols = page.tilelength, page.tilewidth
        tiles_across = math.ceil(page.imagewidth / tile_cols)
        window = np.empty((r1 - r0, c1 - c0), dtype="<f4")
        segments = []
        for tr in range(r0 // tile_rows, (r1 - 1) // tile_rows + 1):
            for tc in range(c0 // tile_cols, (c1 - 1) // tile_cols + 1):
                index = tr * tiles_across + tc
                offset, size = page.dataoffsets[index], page.databytecounts[index]
                stream.seek(offset)
                encoded = stream.read(size)
                decoded, _, _ = page.decode(encoded, index)
                tile = decoded.reshape(tile_rows, tile_cols)
                tile_r, tile_c = tr * tile_rows, tc * tile_cols
                rlo, rhi = max(r0, tile_r), min(r1, tile_r + tile_rows)
                clo, chi = max(c0, tile_c), min(c1, tile_c + tile_cols)
                window[rlo-r0:rhi-r0, clo-c0:chi-c0] = tile[rlo-tile_r:rhi-tile_r, clo-tile_c:chi-tile_c]
                segments.append({"index": index, "sha256": hashlib.sha256(encoded).hexdigest()})
        nodata = float(page.tags["GDAL_NODATA"].value)

    # NOAA InPort item 79990 documents -99 as a class for ocean-connected water.
    # Export it as a mask so the sentinel cannot be mistaken for bathymetry.
    open_water = window == OPEN_WATER
    valid_mask = np.isfinite(window) & (window != nodata) & ~open_water
    valid = window[valid_mask]
    if valid.size == 0:
        raise ValueError("The Ferry Building window has no valid terrain elevations")
    source_bytes = window.tobytes()
    source_sha256 = hashlib.sha256(source_bytes).hexdigest()
    window[~valid_mask] = np.nan
    path.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(path / "sf_embarcadero_elevation.npz", elevation_m=window, open_water=open_water)
    metadata = {
        "source": {"url": RASTER, "catalog_url": CATALOG, "etag": remote.etag,
                   "process_metadata_url": "https://www.fisheries.noaa.gov/inport/item/79990",
                   "last_modified": remote.last_modified, "tiles": segments,
                   "window_sha256": source_sha256},
        "horizontal_datum": "NAD83(2011)", "vertical_datum": "NAVD88", "vertical_unit": "m",
        "registration": "pixel corners, column east, row south",
        "geotransform": [x0 + c0 * dx, dx, 0, y0 - r0 * dy, 0, -dy],
        "shape": list(window.shape), "source_nodata": nodata, "source_open_water": OPEN_WATER,
        "terrain_cells": int(valid.size), "open_water_cells": int(open_water.sum()),
        "missing_cells": int(window.size - valid.size - open_water.sum()),
        "minimum_m": float(valid.min()), "maximum_m": float(valid.max()),
        "elevation_sha256": hashlib.sha256(window.tobytes()).hexdigest(),
        "open_water_sha256": hashlib.sha256(open_water.tobytes()).hexdigest(),
    }
    metadata_json = json.dumps(metadata, indent=2) + "\n"
    (path / "sf_embarcadero_elevation.json").write_text(metadata_json, encoding="utf-8")
    if web_assets is not None:
        web_assets.mkdir(parents=True, exist_ok=True)
        (web_assets / "sf_embarcadero_elevation.f32").write_bytes(source_bytes)
        (web_assets / "sf_embarcadero_elevation.json").write_text(metadata_json, encoding="utf-8")
    print(f"{valid.size:,} terrain cells, {open_water.sum():,} open-water cells")
    print(f"{len(segments)} source tiles, {remote.bytes_read:,} bytes read")
    print(metadata["elevation_sha256"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output_directory", type=Path)
    parser.add_argument("--web-assets", type=Path, help="Also export the browser raster and its metadata")
    options = parser.parse_args()
    extract(options.output_directory, options.web_assets)
