# names2.json + bb.json -> MLB-Trivial-Pursuit/pp-photos.js  (raw Pinpoint name -> 'e<espnId>' or BBRef headshot path)
import json, os, collections
N=json.load(open('names2.json')); bb=json.load(open('bb.json')) if os.path.exists('bb.json') else {}
pre='https://www.baseball-reference.com/req/'
m={}
for x in N:
    if x.get('espn'): m[x['name']]='e'+x['espn']; continue
    u=x.get('bb') or bb.get(x.get('bbref') or '')
    if u and u.startswith(pre): m[x['name']]='b'+u[len(pre):]
req=collections.Counter(v[1:].split('/')[0] for v in m.values() if v[0]=='b').most_common(1)
R=req[0][0] if req else ''
for k,v in m.items():
    if v[0]=='b' and v[1:].startswith(R+'/images/headshots/'): m[k]='h'+v[1+len(R)+len('/images/headshots/'):].removesuffix('.jpg')
out=os.path.expanduser('~/Downloads/MLB-Trivial-Pursuit/pp-photos.js')
open(out,'w').write('// MLB Pinpoint headshots by list name: e = ESPN athlete id, h = Baseball-Reference headshot (req stamp below), b = full BBRef path.\n// Built from the jomboytrivia MLB Daily + Mini schedules; ESPN first, Baseball-Reference for everyone ESPN lacks.\nwindow.PP_PHOTOS='+json.dumps({'req':R,'m':m},separators=(',',':'),ensure_ascii=False)+';\n')
print(len(m),'of',len(N),'names have a photo;',sum(1 for v in m.values() if v[0]!='e'),'from BBRef;',os.path.getsize(out),'bytes')
