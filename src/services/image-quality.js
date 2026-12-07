import sharp from "sharp";
export const QUALITY_VERSION="quality-v1";
export const MAX_IMAGE_PIXELS=32_000_000;
export const REVIEW_MARKER="[EVIDENCE REVIEW REQUIRED — not authenticated; human verification only]";
export function reviewRequested(value){
 if(value==null||value===false||value==="false")return false;
 if(value===true||value==="true")return true;
 throw new TypeError("evidenceReviewRequested must be a boolean");
}
export function reviewNotes(notes){return REVIEW_MARKER+(notes?"\n"+String(notes):"");}
export function hasReviewMarker(notes){return typeof notes==="string"&&notes.startsWith(REVIEW_MARKER);}
// The same grayscale and four-neighbor Laplacian algorithm is used in both clients.
// Measurements are quality warnings, not authenticity scores.
export function measureQuality(rgb,width,height,channels=3){
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<3||height<3||rgb.length!==width*height*channels||![3,4].includes(channels))throw Error("Invalid decoded pixels");
 const gray=new Float64Array(width*height);let brightness=0;
 for(let i=0;i<gray.length;i++){
  const k=i*channels,a=channels===4?rgb[k+3]/255:1;
  const v=(0.299*rgb[k]+0.587*rgb[k+1]+0.114*rgb[k+2])*a;gray[i]=v;brightness+=v;
 }
 brightness/=gray.length;let sum=0,squares=0,n=0;
 for(let y=1;y<height-1;y++)for(let x=1;x<width-1;x++){
  const i=y*width+x,v=gray[i-1]+gray[i+1]+gray[i-width]+gray[i+width]-4*gray[i];sum+=v;squares+=v*v;n++;
 }
 const sharpness=Math.max(0,squares/n-(sum/n)**2),reasons=[];
 if(brightness<60)reasons.push("TOO_DARK");
 if(sharpness<60)reasons.push("TOO_BLURRY");
 return {version:QUALITY_VERSION,status:reasons.length?"REVIEW":"PASS",brightness,sharpness,reasons};
}
export async function inspectImageQuality(bytes){
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>10*1024*1024)throw Error("Invalid image size");
 const image=sharp(bytes,{limitInputPixels:MAX_IMAGE_PIXELS,failOn:"error",animated:false});
 const metadata=await image.metadata();
 if(!["jpeg","png","webp"].includes(metadata.format)||!metadata.width||!metadata.height||metadata.width*metadata.height>MAX_IMAGE_PIXELS||metadata.width<3||metadata.height<3||(metadata.pages??1)>1)throw Error("Invalid or unsupported original");
 const {data,info}=await image.autoOrient().resize({width:640,height:640,fit:"inside",withoutEnlargement:true,kernel:"linear"}).flatten({background:"#000000"}).toColourspace("srgb").removeAlpha().raw().toBuffer({resolveWithObject:true});
 return measureQuality(data,info.width,info.height,info.channels);
}
