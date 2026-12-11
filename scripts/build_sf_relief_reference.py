"""Generate one SF relative terrain comparison from saved official USGS GeoTIFFs."""
import hashlib
import json
import math
import sys
from pathlib import Path

from PIL import Image

ROOT=Path(__file__).resolve().parents[1]
G=ROOT/"src/ymir/data"
src=(G/"sf_embarcadero_district.json").read_bytes()
obj=json.loads(src)
grid=obj["dem"]
n=grid["grid_n"]
xs=[-276,-236,-196,-156,-116,-76,-36]
zs=[-190,-120,-50,20,90,160]


def stored(x,z):
    u=(x-grid["center_m"][0])/grid["width_m"]*(n-1)+(n-1)/2
    v=(z-grid["center_m"][1])/grid["depth_m"]*(n-1)+(n-1)/2
    i,j=int(u),int(v)
    assert 0<=i<n-1 and 0<=j<n-1
    a,b=u-i,v-j
    E=grid["elevation_m"]
    if a+b<=1:
        return E[j][i]*(1-a-b)+E[j][i+1]*a+E[j+1][i]*b
    return E[j+1][i+1]*(a+b-1)+E[j][i+1]*(1-b)+E[j+1][i]*(1-a)


def geographic(x,z,alternate=False):
    lat,lon=obj["lat"],obj["lon"]
    c=math.cos(math.radians(lat))
    east,north=111320*c,111320
    if alternate:
        a=6378137
        e2=0.0066943799901413165
        q=math.sqrt(1-e2*math.sin(math.radians(lat))**2)
        east,north=(a/q)*c*math.pi/180,(a*(1-e2)/(q**3))*math.pi/180
    return lon+x/east,lat-z/north


def raster(p):
    im=Image.open(p)
    assert im.mode=="F" and im.height>400 and im.width>400
    dx,dy,_=im.tag_v2[33550]
    i,j,_,west,north,_=im.tag_v2[33922]
    keys=im.tag_v2[34735]
    assert not i and not j and dx>0 and dy>0
    ids={keys[k]:keys[k+3] for k in range(4,len(keys),4)}
    assert ids[2048]==4326 and ids[1025]==1  # EPSG:4326 and PixelIsArea
    return im,(dx,dy,west,north)


def get(data,geo,mode):
    im,(dx,dy,west,north)=data
    u,v=(geo[0]-west)/dx,(north-geo[1])/dy
    assert 2<u<im.width-2 and 2<v<im.height-2
    if mode=="nearest":
        val=im.getpixel((int(u),int(v)))
    else:
        i,j=math.floor(u-.5),math.floor(v-.5)
        a,b=u-.5-i,v-.5-j
        val=sum(im.getpixel((i+x,j+y))*(a if x else 1-a)*(b if y else 1-b) for y in (0,1) for x in (0,1))
    assert math.isfinite(val) and -10<val<100
    return val


def stats(values):
    return [round(sum(abs(v) for v in values)/len(values),4),round(max(map(abs,values)),4)]


def main(first,second):
    a,b=map(raster,(first,second))
    lines=[]
    for z in zs:
        vals=[stored(x,z) for x in xs]
        obs=[get(a,geographic(x,z),"nearest") for x in xs]
        alt=[get(a,geographic(x,z),"bilinear") for x in xs]
        coarse=[get(b,geographic(x,z),"nearest") for x in xs]
        crs=[get(a,geographic(x,z,True),"nearest") for x in xs]
        diffs=[[(st-vals[0])-(o-c[0]) for st,o in zip(vals,c)] for c in (obs,alt,coarse,crs)]
        lines.append({"z_m":z,"x_m":xs,"stored_rel_m":[round(v-vals[0],4) for v in vals],
            "usgs_rel_m":[round(v-obs[0],4) for v in obs],
            "diagnostic_mae_max_m":[stats(d[1:]) for d in diffs]})
    data={"schema":"ymir.terrain-relief-reference.v1","district_id":obj["district_id"],
        "source_snapshot_sha256":hashlib.sha256(src).hexdigest(),
        "sources":{"as_stored":obj["dem_attribution"],"reference":"USGS 3DEP Bare Earth DEM dynamic export",
            "reference_url":"https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer",
            "reference_fetched_date":"2026-12-11","reference_type":"different_product_not_ground_truth",
            "datum":"separate_anchor_zero_no_vertical_transform",
            "raster_sha256":[hashlib.sha256(Path(q).read_bytes()).hexdigest() for q in (first,second)]},
        "profiles":lines}
    print(json.dumps(data,indent=2))


if __name__=="__main__":
    main(*sys.argv[1:])
