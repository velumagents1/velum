import asyncio,json,base64,sys,urllib.request,random
import websockets
async def main(url,out,w,mobile):
    t=json.load(urllib.request.urlopen(urllib.request.Request('http://localhost:29229/json/new?about:blank',method='PUT')))
    async with websockets.connect(t['webSocketDebuggerUrl'],max_size=None) as ws:
        i=0
        async def cmd(m,p={}):
            nonlocal i;i+=1;await ws.send(json.dumps({'id':i,'method':m,'params':p}))
            while True:
                r=json.loads(await ws.recv())
                if r.get('id')==i:return r.get('result',{})
        await cmd('Emulation.setDeviceMetricsOverride',{'width':w,'height':900 if not mobile else 844,'deviceScaleFactor':1,'mobile':mobile})
        await cmd('Page.enable')
        await cmd('Page.navigate',{'url':url+('&' if '?' in url else '?')+'r='+str(random.random())})
        await asyncio.sleep(4)
        await cmd('Runtime.evaluate',{'expression':'document.querySelectorAll(".reveal").forEach(e=>e.classList.add("in"));1'})
        await asyncio.sleep(1.2)
        m=await cmd('Page.getLayoutMetrics');h=int(m['cssContentSize']['height'])
        r=await cmd('Page.captureScreenshot',{'format':'png','captureBeyondViewport':True,'clip':{'x':0,'y':0,'width':w,'height':h,'scale':1}})
        open(out,'wb').write(base64.b64decode(r['data']))
        await cmd('Target.closeTarget',{'targetId':t['id']}) if False else None
    urllib.request.urlopen('http://localhost:29229/json/close/'+t['id'])
    print(out,h)
asyncio.run(main(sys.argv[1],sys.argv[2],int(sys.argv[3]),sys.argv[4]=='m'))
