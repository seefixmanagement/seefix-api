import sharp from "sharp";
export async function qualityFixture({dark=false,flat=false,format="jpeg"}={}){
 const width=96,height=96,data=Buffer.alloc(width*height*3);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const v=dark?8:flat?140:((Math.floor(x/4)+Math.floor(y/4))%2?210:90);
  data.fill(v,(y*width+x)*3,(y*width+x)*3+3);
 }
 return sharp(data,{raw:{width,height,channels:3}}).toFormat(format).toBuffer();
}
