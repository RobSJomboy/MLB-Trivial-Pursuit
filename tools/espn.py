import json, re, urllib.request, urllib.parse, unicodedata, time, os, concurrent.futures as cf
H=os.path.expanduser('~/Downloads/Savant-Spotlight/')
ss=json.loads(re.search(r'window.SS_PHOTOS=(\{.*\});',open(H+'photos.js').read()).group(1))
bb=json.load(open(H+'tools/photos.json'))
fix={'Henry Aaron':'aaronha01','Jon Niese':'niesejo01','Grover Alexander':'alexape01'}
N=json.load(open('names.json'))
def norm(s):
    s=unicodedata.normalize('NFD',s); s=''.join(c for c in s if not unicodedata.combining(c)).lower()
    s=re.sub(r'\(.*?\)','',s); s=re.sub(r'\b(jr|sr|ii|iii|iv)\b\.?','',s); return re.sub(r'[^a-z]','',s)
def search(n):
    q=re.sub(r'\(.*?\)','',n).strip()
    for a in range(3):
        try:
            u='https://site.web.api.espn.com/apis/search/v2?'+urllib.parse.urlencode({'query':q,'limit':8,'type':'player'})
            j=json.load(urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'Mozilla/5.0'}),timeout=15))
            hits=[]
            for g in j.get('results',[]):
                for c in g.get('contents',[]):
                    if c.get('defaultLeagueSlug')=='mlb' and norm(c.get('displayName',''))==norm(q):
                        m=re.search(r'~a:(\d+)',c.get('uid',''))
                        if m: hits.append((m.group(1), bool((c.get('image') or {}).get('default'))))
            return hits
        except Exception: time.sleep(2)
    return None
def work(x):
    if x['name'] in fix: x['bbref']=fix[x['name']]
    m=str(x['mlbam']) if x['mlbam'] else None
    if m and m in ss['e']: x['espn']=ss['e'][m]; return x
    if m and m in bb and bb[m].get('img'): x['bb']=bb[m]['img']; return x
    h=search(x['name'])
    x['hits']=h
    if h and not x['amb'] and len(h)==1 and h[0][1]: x['espn']=h[0][0]
    return x
with cf.ThreadPoolExecutor(4) as ex: N=list(ex.map(work,N))
json.dump(N,open('names2.json','w'))
e=sum(1 for x in N if x.get('espn')); b=sum(1 for x in N if x.get('bb'))
left=[x for x in N if not x.get('espn') and not x.get('bb')]
print('espn',e,'bbref already',b,'left',len(left),'of',len(N)); print([x['name'] for x in left[:30]])
