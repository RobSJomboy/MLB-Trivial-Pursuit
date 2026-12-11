# Baseball-Reference headshots for Pinpoint names ESPN lacks. 6s between pages (robots says 3s); stops on the first 429. Resumable.
import json, re, sys, time, urllib.request, urllib.error, os
UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
N=json.load(open('names2.json'))
jobs=sorted({x['bbref'] for x in N if x.get('bbref') and not x.get('espn') and not x.get('bb')})
OUT='bb.json'; done=json.load(open(OUT)) if os.path.exists(OUT) else {}
IMG=re.compile(r'(https://www\.baseball-reference\.com/req/\d+/images/headshots/[^"\']+)')
print('jobs',len(jobs),'already',len(done),flush=True)
n=0
for b in jobs:
    if b in done: continue
    url=f'https://www.baseball-reference.com/players/{b[0]}/{b}.shtml'
    for a in range(3):
        try:
            html=urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':UA}),timeout=30).read().decode('utf-8','replace')
            m=IMG.search(html); done[b]=m.group(1) if m else None; break
        except urllib.error.HTTPError as e:
            if e.code==429: json.dump(done,open(OUT,'w')); print('429 — stopping',len(done),flush=True); sys.exit(2)
            if e.code==404: done[b]=None; break
            time.sleep(15)
        except Exception as e: print('ERR',b,e,flush=True); time.sleep(15)
    n+=1; json.dump(done,open(OUT,'w'))
    if n%50==0: print(f'{len(done)}/{len(jobs)} {sum(1 for v in done.values() if v)} photos',flush=True)
    time.sleep(6)
print('FINISHED',len(done),sum(1 for v in done.values() if v),flush=True)
