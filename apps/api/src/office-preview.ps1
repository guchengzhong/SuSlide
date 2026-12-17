Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class SuSlideObjectMatte {
 public static int[] Save(string whiteFile,string blackFile,string output) {
  using(var white=new Bitmap(whiteFile)) using(var black=new Bitmap(blackFile)) {
   int w=white.Width,h=white.Height;
   if(black.Width!=w||black.Height!=h)throw new InvalidOperationException("Mismatched render sizes");
   var rect=new Rectangle(0,0,w,h);
   var wd=white.LockBits(rect,ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
   var bd=black.LockBits(rect,ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
   var wb=new byte[wd.Stride*h];var bb=new byte[bd.Stride*h];var rgba=new byte[w*h*4];
   try { Marshal.Copy(wd.Scan0,wb,0,wb.Length);Marshal.Copy(bd.Scan0,bb,0,bb.Length); }
   finally {white.UnlockBits(wd);black.UnlockBits(bd);}
   int left=w,top=h,right=-1,bottom=-1;
   for(int y=0;y<h;y++)for(int x=0;x<w;x++) {
    int wi=y*wd.Stride+x*4,bi=y*bd.Stride+x*4,i=(y*w+x)*4;
    int d0=wb[wi]-bb[bi],d1=wb[wi+1]-bb[bi+1],d2=wb[wi+2]-bb[bi+2];
    int median=d0+d1+d2-Math.Min(d0,Math.Min(d1,d2))-Math.Max(d0,Math.Max(d1,d2));
    int alpha=Math.Max(0,Math.Min(255,255-median));if(alpha<3)continue;
    for(int c=0;c<3;c++)rgba[i+c]=(byte)Math.Max(0,Math.Min(255,(bb[bi+c]*255+alpha/2)/alpha));
    rgba[i+3]=(byte)alpha;left=Math.Min(left,x);top=Math.Min(top,y);right=Math.Max(right,x);bottom=Math.Max(bottom,y);
   }
   if(right<left){using(var blank=new Bitmap(1,1))blank.Save(output,ImageFormat.Png);return new int[]{0,0,0,0};}
   using(var full=new Bitmap(w,h,PixelFormat.Format32bppArgb)) {
    var data=full.LockBits(rect,ImageLockMode.WriteOnly,PixelFormat.Format32bppArgb);
    try{Marshal.Copy(rgba,0,data.Scan0,rgba.Length);}finally{full.UnlockBits(data);}
    using(var cropped=full.Clone(new Rectangle(left,top,right-left+1,bottom-top+1),PixelFormat.Format32bppArgb))cropped.Save(output,ImageFormat.Png);
   }
   return new int[]{left,top,right-left+1,bottom-top+1};
  }
 }
}
'@
function Remember-Visibility($shapes,$visibility) {
  foreach($shape in $shapes){$visibility[[string]$shape.Id]=$shape.Visible;if($shape.Type -eq 6){Remember-Visibility $shape.GroupItems $visibility}}
}
function Restore-Children($shape,$visibility) {
  if($shape.Type -eq 6){foreach($child in $shape.GroupItems){$child.Visible=$visibility[[string]$child.Id];Restore-Children $child $visibility}}
}
