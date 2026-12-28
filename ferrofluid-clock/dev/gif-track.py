# blobs per GIF frame: centroid, top, bottom, width, height, area (px of 468), after thresholding dark pixels inside the glass
import subprocess,sys,glob
W=H=468
prev=None
for n,f in enumerate(sorted(glob.glob('dev/out/gif/f_*.png'))):
    d=subprocess.run(['ffmpeg','-v','error','-i',f,'-pix_fmt','gray','-f','rawvideo','-'],capture_output=True).stdout
    m=[1 if v<75 else 0 for v in d]
    chg=0 if prev is None else sum(a!=b for a,b in zip(m,prev)); prev=m[:]
    seen=bytearray(W*H); out=[]
    for s in range(W*H):
        x=s%W;y=s//W
        if x<108 or y>398+0.07*(x-108) or not m[s] or seen[s]: continue
        st=[s];seen[s]=1;px=[]
        while st:
            c=st.pop();px.append(c);cx=c%W;cy=c//W
            for q,ok in((c-1,cx>108),(c+1,cx<W-1),(c-W,cy>0),(c+W,cy<398+0.07*(cx-108)-1)):
                if ok and m[q] and not seen[q]: seen[q]=1;st.append(q)
        if len(px)>=60:
            xs=[c%W for c in px];ys=[c//W for c in px]
            out.append((min(ys),max(ys),sum(xs)//len(xs),max(xs)-min(xs)+1,len(px)))
    out.sort(key=lambda b:(b[2],b[0]))
    print(f'{n:2d} t={n*.14:.2f} chg={chg:5d} '+' | '.join(f'x{b[2]} {b[0]}-{b[1]} w{b[3]} a{b[4]}' for b in out))
