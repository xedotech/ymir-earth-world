"""Real B03 transport, WebGL draw, and exact revision evidence in the district app."""
import argparse, json, re, math
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright
ROOT=Path(__file__).resolve().parents[1]
class Static(SimpleHTTPRequestHandler):
    def do_GET(self):
        if urlsplit(self.path).path in ("/", "/lab"):
            self.path="/index.html"
        super().do_GET()
    def log_message(self,*args):
        pass


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--api',required=True)
    ap.add_argument('--chromium',required=True)
    ap.add_argument('--screenshot',type=Path)
    args=ap.parse_args()
    up=urlsplit(args.api)
    assert up.scheme=='http' and up.hostname=='127.0.0.1' and up.port
    static=ThreadingHTTPServer(('127.0.0.1',0),partial(Static,directory=str(ROOT/'dist')))
    Thread(target=static.serve_forever,daemon=True).start()
    origin=f'http://127.0.0.1:{static.server_port}'
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=args.chromium,args=['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'])
        p=browser.new_page(viewport={'width':1050,'height':780},reduced_motion='reduce',service_workers='block')
        p.set_default_timeout(40000)
        chains=[]; proofs=[]; errors=[]; state={'offline':False,'wrong':False}
        p.on('pageerror',lambda error: errors.append(str(error)))
        def relay(route):
            if not route.request.url.startswith(origin+'/'):
                return route.abort()
            u=urlsplit(route.request.url)
            if not u.path.startswith('/api/'):
                return route.continue_()
            if u.path in ('/api/world/bootstrap','/api/earth/site-twin') or u.path=='/api/world/coupled-run' or u.path.startswith(('/api/world/coupled-context/','/api/proofpack/')):
                if state['offline'] and u.path not in ('/api/world/bootstrap','/api/earth/site-twin'):
                    return route.fulfill(status=404,body='offline',content_type='text/plain')
                target=args.api+u.path+('?' + u.query if u.query else '')
                res=route.fetch(url=target,timeout=60000,max_redirects=0)
                assert res.ok
                obj=res.json()
                if u.path=='/api/world/coupled-run':
                    chains.append(obj)
                    if state['wrong']:
                        obj=json.loads(json.dumps(obj))
                        obj['results']['fea']['inputs']['height_m']=.08
                        return route.fulfill(response=res,json=obj)
                if u.path.startswith('/api/proofpack/'):
                    proofs.append(obj)
                return route.fulfill(response=res)
            return route.fulfill(status=404,body='not in loopback fixture',content_type='text/plain')
        p.route('**/*',relay)
        p.goto(origin+'/lab?district=london',wait_until='domcontentloaded')
        expect(p.get_by_test_id('btn-district-london')).to_have_class(re.compile('primary'),timeout=60000)
        p.locator('.hud-left').get_by_role('button',name='Discover',exact=True).click()
        card=p.get_by_role('region',name='Airflow to structure demo')
        mesh=p.locator('.viewport-layer')
        section=card.get_by_label('Beam section depth')
        undo=card.get_by_role('button',name='Undo beam edit')
        run=card.get_by_role('button',name='Run airflow → structure')
        focus=card.get_by_role('button',name='View test beam')
        live=card.get_by_role('region',name='Coupled run evidence')
        export=card.get_by_role('button',name='Download context-bound Proof Pack JSON')
        r0='beam-v1:london:h120mm'; r1='beam-v1:london:h180mm'
        def view(rev,depth):
            expect(mesh).to_have_attribute('data-civil-mesh-revision',rev)
            expect(mesh).to_have_attribute('data-civil-mesh-height-mm',str(depth))
            focus.click()
            expect(mesh).to_have_attribute('data-civil-mesh-drawn',rev,timeout=20000)
        def solve(rev):
            run.click()
            expect(live).to_contain_text(rev,timeout=65000)
            expect(export).to_be_visible()
            c=chains[-1]; f=c['results']['fea']; ctx=next(s['context_id'] for s in c['steps'] if s['node_id']=='fea')
            expect(mesh).to_have_attribute('data-civil-mesh-run',f['run_id'])
            expect(mesh).to_have_attribute('data-civil-mesh-context',ctx)
            target=-f['series']['deflection_profile_mm'][-1]*.1
            assert abs(float(mesh.get_attribute('data-civil-mesh-curve-tip-m'))-target)<2e-7
            return {'revision':rev,'run':f['run_id'],'context':ctx,'depth_m':f['inputs']['height_m'],
                    'load_n':f['inputs']['tip_load_N'],'deflection_mm':f['claims'][0]['quantity']['value']}

        view(r0,120)
        first=solve(r0)
        section.select_option('0.18')
        expect(live).to_have_count(0)
        expect(export).to_have_count(0)
        expect(mesh).not_to_have_attribute('data-civil-mesh-run',first['run'])
        view(r1,180)
        second=solve(r1)
        assert first['load_n']==second['load_n'] and second['deflection_mm']<first['deflection_mm']
        assert first['run']!=second['run'] and first['context']!=second['context']
        with p.expect_download(timeout=45000) as d:
            export.click()
        bundle=json.loads(Path(d.value.path()).read_text())
        assert bundle['ancestry']['context_id']==second['context'] and bundle['run_id']==second['run']
        if args.screenshot:
            # No environmental claim: this is the local reconstructed district and modeled test prop.
            p.screenshot(path=str(args.screenshot),timeout=30000)
        undo.click()
        expect(live).to_have_count(0)
        view(r0,120)
        replay=solve(r0)
        assert replay==first
        state['wrong']=True
        run.click()
        expect(card.get_by_role('alert')).to_contain_text('No usable live chain result')
        expect(live).to_have_count(0)
        expect(export).to_have_count(0)
        assert mesh.get_attribute('data-civil-mesh-run') is None
        state['wrong']=False; state['offline']=True
        run.click()
        expect(card.get_by_role('alert')).to_contain_text('This demo needs a live solver.')
        expect(live).to_have_count(0)
        assert mesh.get_attribute('data-civil-mesh-run') is None
        assert not errors,errors
        print(json.dumps({'baseline':first,'edited':second,'exact_undo_replay':replay==first,
            'proof_downloaded':len(proofs)==1,'geometry_draw_confirmed_both':True,'wrong_dimensions_cleared':True,
            'offline_result_cleared':True,'scope':'actual local Chromium Three.js canvas and local FastAPI; recorded district bootstrap; no field validation'},indent=2))
        browser.close()
    static.shutdown()

if __name__=='__main__': main()
