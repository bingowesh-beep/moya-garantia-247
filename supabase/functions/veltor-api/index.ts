import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers:cors});
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {auth:{persistSession:false,autoRefreshToken:false}});
const safeSelect = "*, clients(id,full_name,phone,telegram_id), masters(id,full_name,specialty), labor_items(*), materials(*), warranty_history(*), job_photos(*)";
async function sha(s:string){const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");}
async function legacyPhotoUrls(job:any){
 if(!job?.share_token||!Array.isArray(job.job_photos)||!job.job_photos.length)return {};
 try{
  const url="https://rbspkikhbpbmwgeaptvk.supabase.co/functions/v1/moya-garantia-api?share="+encodeURIComponent(String(job.share_token));
  const response=await fetch(url,{redirect:"follow"});
  if(!response.ok)return {};
  const html=await response.text();
  const result:Record<string,string>={};
  const pattern=/<a class="photo" href="[^"]+"[^>]*>[\s\S]*?<img[^>]*src="([^"]+)"[^>]*>[\s\S]*?<span>([\s\S]*?)<\/span>[\s\S]*?<\/a>/gi;
  for(const match of html.matchAll(pattern)){
   const label=match[2].replace(/&#(\\d+);/g,(_m:string,code:string)=>String.fromCodePoint(Number(code))).replace(/<[^>]*>/g,"").trim();
   const type=label.includes("До работы")?"before":"after";
   result[type]=match[1].replace(/&amp;/g,"&");
  }
  return result;
 }catch(error){console.error("VELTOR_LEGACY_PHOTO_FALLBACK",error);return {};}
}
async function photos(jobs:any[]){
 return await Promise.all((jobs||[]).map(async j=>{
  const legacy=await legacyPhotoUrls(j);
  j.job_photos=await Promise.all((j.job_photos||[]).map(async(p:any)=>{
   const {data,error}=await db.storage.from("job-photos").createSignedUrl(p.file_path,3600);
   return {...p,signed_url:(error?null:data?.signedUrl)||legacy[p.photo_type]||null};
  }));
  return j;
 }));
}
function addDays(s:string,n:number){const [y,m,d]=s.split("-").map(Number);return new Date(Date.UTC(y,m-1,d+n)).toISOString().slice(0,10);}
function addMonths(s:string,n:number){const [y,m,d]=s.split("-").map(Number);const t=m-1+n, yy=y+Math.floor(t/12), mm=((t%12)+12)%12;return new Date(Date.UTC(yy,mm,Math.min(d,new Date(Date.UTC(yy,mm+1,0)).getUTCDate()))).toISOString().slice(0,10);}

async function hmacSha256(key:Uint8Array,message:string){
 const cryptoKey=await crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return new Uint8Array(await crypto.subtle.sign("HMAC",cryptoKey,new TextEncoder().encode(message)));
}
async function verifyTelegramAdminInitData(raw:string){
 const botToken=Deno.env.get("TELEGRAM_BOT_TOKEN")||"";
 if(!botToken||!raw||raw.length>8192)return false;
 const params=new URLSearchParams(raw);
 const received=params.get("hash")||"";
 if(!/^[a-f0-9]{64}$/i.test(received))return false;
 params.delete("hash");
 const pairs=[...params.entries()].sort(([a],[b])=>a.localeCompare(b));
 const check=pairs.map(([k,v])=>k+"="+v).join("\n");
 const secret=await hmacSha256(new TextEncoder().encode("WebAppData"),botToken);
 const digest=await hmacSha256(secret,check);
 const actual=[...digest].map(x=>x.toString(16).padStart(2,"0")).join("");
 let diff=0;for(let i=0;i<64;i++)diff|=actual.charCodeAt(i)^received.toLowerCase().charCodeAt(i);
 if(diff!==0)return false;
 const authDate=Number(params.get("auth_date")||0);
 if(!Number.isFinite(authDate)||Math.abs(Date.now()/1000-authDate)>86400)return false;
 let user:any;try{user=JSON.parse(params.get("user")||"{}");}catch{return false;}
 return String(user.id||"")==="7573920899";
}
async function createAdminSession(){
 const bytes=crypto.getRandomValues(new Uint8Array(32));
 const token=[...bytes].map(x=>x.toString(16).padStart(2,"0")).join("");
 const expires=new Date(Date.now()+30*24*60*60*1000).toISOString();
 const {error}=await db.from("vg_admin_sessions").insert({token_hash:await sha(token),username:"VELTOR",expires_at:expires});
 if(error)throw error;
 return {ok:true,token,expires_at:expires};
}

async function requireAdmin(req:Request){const token=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");if(!token||token.length<40)return false;const {data,error}=await db.from("vg_admin_sessions").select("username").eq("token_hash",await sha(token)).gt("expires_at",new Date().toISOString()).maybeSingle();return !error&&!!data;}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({ok:false,error:"Method not allowed"},405);
 try{
  const b=await req.json();const action=String(b.action||"");
  if(action==="telegram_admin_login"){
   if(!await verifyTelegramAdminInitData(String(b.init_data||"")))return reply({ok:false,error:"Этот Telegram-аккаунт не имеет доступа."},403);
   return reply(await createAdminSession());
  }
  if(action==="login"){
   const {count,error:countError}=await db.from("vg_login_attempts").select("id",{count:"exact",head:true}).gt("attempted_at",new Date(Date.now()-15*60*1000).toISOString());
   if(countError)throw countError;if((count||0)>=8)return reply({ok:false,error:"Слишком много попыток. Подождите 15 минут."},429);
   const username=String(b.username||"").trim().toUpperCase(),password=String(b.password||"");
   if(username!=="VELTOR"||password.length<8||password.length>128){await db.from("vg_login_attempts").insert({});return reply({ok:false,error:"Неверный логин или пароль."},401);}
   const {data:valid,error}=await db.rpc("vg_verify_admin",{p_username:username,p_password:password});
   if(error)throw error;if(!valid){await db.from("vg_login_attempts").insert({});return reply({ok:false,error:"Неверный логин или пароль."},401);}
   const bytes=crypto.getRandomValues(new Uint8Array(32));const token=[...bytes].map(x=>x.toString(16).padStart(2,"0")).join("");
   const expires=new Date(Date.now()+30*24*60*60*1000).toISOString();
   const {error:saveError}=await db.from("vg_admin_sessions").insert({token_hash:await sha(token),username,expires_at:expires});if(saveError)throw saveError;
   return reply({ok:true,token,expires_at:expires});
  }
  if(action==="admin_create_client_invite"){
   if(!await requireAdmin(req))return reply({ok:false,error:"Сеанс завершён. Войдите снова."},401);
   const clientId=Number(b.client_id);
   if(!Number.isSafeInteger(clientId))return reply({ok:false,error:"Неверный клиент."},400);
   const {data:client,error:ce}=await db.from("clients").select("id,full_name,telegram_id").eq("id",clientId).maybeSingle();
   if(ce)throw ce;if(!client)return reply({ok:false,error:"Клиент не найден."},404);
   if(client.telegram_id)return reply({ok:false,error:"Telegram этого клиента уже привязан."},409);
   const token=[...crypto.getRandomValues(new Uint8Array(16))].map(x=>x.toString(16).padStart(2,"0")).join("");
   const {error}=await db.from("client_invites").insert({client_id:clientId,invite_token:token});
   if(error)throw error;
   let username="MoyaGarantia247Bot";
   const botToken=Deno.env.get("TELEGRAM_BOT_TOKEN")||"";
   if(botToken){try{const me=await fetch("https://api.telegram.org/bot"+botToken+"/getMe");const payload=await me.json();if(payload.ok&&payload.result?.username)username=payload.result.username;}catch(e){console.error("VELTOR_BOT_USERNAME",e);}}
   return reply({ok:true,client_name:client.full_name,invite_link:"https://t.me/"+username+"?start=link_"+token,expires_in_days:7});
  }
  if(action==="client_jobs"){
   const token=String(b.share_token||"");if(!/^[a-f0-9]{32}$/.test(token))return reply({ok:false,error:"Ссылка недействительна."},404);
   const {data:job,error}=await db.from("jobs").select("*,clients(full_name),masters(id,full_name,specialty),labor_items(*),materials(*),warranty_history(*),job_photos(*)").eq("share_token",token).maybeSingle();
   if(error)throw error;if(!job)return reply({ok:false,error:"Гарантийная запись не найдена."},404);
   const {data:agreement,error:agreementError}=await db.from("job_agreements").select("*").eq("job_id",job.id).maybeSingle();if(agreementError)throw agreementError;
   const [full]=await photos([job]);return reply({ok:true,client:{full_name:job.clients?.full_name||"Клиент"},jobs:[full],agreement:agreement||null});
  }
  if(action==="client_accept_agreement"){
   const token=String(b.share_token||"");if(!/^[a-f0-9]{32}$/.test(token)||b.accept_terms!==true||b.accept_price!==true||b.accept_trip!==true||b.accept_delivery!==true||b.accept_market_price!==true)return reply({ok:false,error:"Подтвердите все обязательные условия соглашения, включая изменение рыночных цен на материалы."},400);
   const {data:job,error:je}=await db.from("jobs").select("id").eq("share_token",token).maybeSingle();if(je)throw je;if(!job)return reply({ok:false,error:"Гарантийная запись не найдена."},404);
   const {data:agreement,error:ae}=await db.from("job_agreements").select("id").eq("job_id",job.id).maybeSingle();if(ae)throw ae;if(!agreement)return reply({ok:false,error:"Соглашение по этой работе не найдено."},404);
   const {error:ue}=await db.from("job_agreements").update({terms_accepted:true,price_accepted:true,trip_accepted:true,delivery_accepted:true,market_price_accepted:true,accepted_at:new Date().toISOString()}).eq("id",agreement.id);if(ue)throw ue;
   return reply({ok:true,message:"Соглашение клиента сохранено."});
  }
  if(action==="public_create_request"){
   const client_name=String(b.client_name||"").trim().slice(0,120);
   const phone=String(b.phone||"").trim().slice(0,40);
   const address=String(b.address||"").trim().slice(0,240);
   const service_type=String(b.service_type||"").trim().slice(0,80);
   const description=String(b.description||"").trim().slice(0,2000);
   const honeypot=String(b.website||"").trim();
   const incomingMedia=Array.isArray(b.media)?b.media:[];
   const allowedTypes=new Set(["image/jpeg","image/png","image/webp","video/mp4","video/quicktime","video/webm"]);
   if(honeypot)return reply({ok:true,message:"Заявка принята."});
   if(client_name.length<2||phone.replace(/\\D/g,"").length<7||!address||!service_type||description.length<5)
    return reply({ok:false,error:"Заполните имя, телефон, адрес, вид услуги и описание проблемы."},400);
   if(incomingMedia.length>5)return reply({ok:false,error:"Можно прикрепить не более 5 файлов."},400);
   let totalBytes=0;
   for(const item of incomingMedia){
    const type=String(item?.content_type||"").toLowerCase(),size=Number(item?.size||0);
    if(!allowedTypes.has(type)||!Number.isSafeInteger(size)||size<1||size>6*1024*1024)
     return reply({ok:false,error:"Поддерживаются фото JPG, PNG, WEBP и видео MP4, MOV, WEBM размером до 20 МБ каждое."},400);
    totalBytes+=size;
   }
   if(totalBytes>30*1024*1024)return reply({ok:false,error:"Общий размер вложений не должен превышать 30 МБ."},400);
   const {count,error:rateError}=await db.from("service_requests").select("id",{count:"exact",head:true}).eq("phone",phone).gt("created_at",new Date(Date.now()-10*60*1000).toISOString());
   if(rateError)throw rateError;
   if((count||0)>=3)return reply({ok:false,error:"С этого номера уже отправлено несколько заявок. Попробуйте через 10 минут."},429);
   const {data:created,error}=await db.from("service_requests").insert({
    client_name,phone,address,service_type,description,telegram_id:null,telegram_username:null,media_file_ids:[],status:"new",client_id:null
   }).select("id,created_at").single();
   if(error)throw error;
   const bucket="service-request-media";
   const {data:buckets,error:bucketListError}=await db.storage.listBuckets();
   if(bucketListError)throw bucketListError;
   if(!(buckets||[]).some((x:any)=>x.name===bucket)){
    const {error:createBucketError}=await db.storage.createBucket(bucket,{public:false});
    if(createBucketError){
     const {data:checkBuckets,error:checkError}=await db.storage.listBuckets();
     if(checkError||!(checkBuckets||[]).some((x:any)=>x.name===bucket))throw createBucketError;
    }
   }
   const stored:any[]=[];
   const uploads:any[]=[];
   for(let i=0;i<incomingMedia.length;i++){
    const item=incomingMedia[i],type=String(item.content_type).toLowerCase();
    const original=String(item.file_name||"file").replace(/[^a-zA-Z0-9._-]/g,"_").slice(-100);
    const ext=(original.includes(".")?original.split(".").pop():"")||({"image/jpeg":"jpg","image/png":"png","image/webp":"webp","video/mp4":"mp4","video/quicktime":"mov","video/webm":"webm"} as Record<string,string>)[type];
    const path=created.id+"/"+crypto.randomUUID()+"."+ext;
    const {data:signed,error:signedError}=await db.storage.from(bucket).createSignedUploadUrl(path);
    if(signedError)throw signedError;
    stored.push({type:type.startsWith("video/")?"video":"photo",file_path:path,file_name:original,content_type:type,size:Number(item.size)});
    uploads.push({path,token:signed.token});
   }
   if(stored.length){
    const {error:updateMediaError}=await db.from("service_requests").update({media_file_ids:stored}).eq("id",created.id);
    if(updateMediaError)throw updateMediaError;
   }
   const botToken=Deno.env.get("TELEGRAM_BOT_TOKEN")||"";
   if(botToken){
    const msg="🆕 Новая заявка VELTOR №"+created.id+"\\n\\nИмя: "+client_name+"\\nТелефон: "+phone+"\\nАдрес: "+address+"\\nУслуга: "+service_type+"\\nОписание: "+description+(stored.length?"\\nВложения: "+stored.length+" (открыть в панели администратора)":"");
    try{await fetch("https://api.telegram.org/bot"+botToken+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:7573920899,text:msg})});}catch(e){console.error("VELTOR_REQUEST_NOTIFY",e);}
   }
   return reply({ok:true,request_id:created.id,uploads,message:"Заявка №"+created.id+" отправлена. Мы свяжемся с вами."});
  }
  if(action==="public_reviews"){
   const {data,error}=await db.from("job_reviews").select("id,rating,review_text,created_at,jobs(job_title,clients(full_name))").eq("status","approved").order("created_at",{ascending:false}).limit(20);
   if(error)throw error;
   return reply({ok:true,reviews:data||[]});
  }
  if(action==="client_submit_review"){
   const token=String(b.share_token||"");
   const rating=Number(b.rating);
   const review_text=String(b.review_text||"").trim().slice(0,1200);
   if(!/^[a-f0-9]{32}$/.test(token)||!Number.isInteger(rating)||rating<1||rating>5)return reply({ok:false,error:"Проверьте ссылку и оценку."},400);
   const {data:job,error:je}=await db.from("jobs").select("id").eq("share_token",token).maybeSingle();
   if(je)throw je;if(!job)return reply({ok:false,error:"Гарантийная запись не найдена."},404);
   const {data,error}=await db.from("job_reviews").insert({job_id:job.id,rating,review_text,status:"pending"}).select("id").single();
   if(error?.code==="23505")return reply({ok:false,error:"Отзыв по этой работе уже отправлен."},409);
   if(error)throw error;
   return reply({ok:true,message:"Спасибо! Отзыв отправлен на проверку."});
  }
  if(action==="logout"){const token=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");if(token)await db.from("vg_admin_sessions").delete().eq("token_hash",await sha(token));return reply({ok:true});}
  if(!await requireAdmin(req))return reply({ok:false,error:"Сеанс завершён. Войдите снова."},401);
  if(action==="me")return reply({ok:true,role:"admin",user:{username:"VELTOR"}});
  if(action==="admin_add_expense"){
   const amount=Number(b.amount),category=String(b.category||"").trim().slice(0,80),description=String(b.description||"").trim().slice(0,1000);
   const spent_on=String(b.spent_on||new Date().toISOString().slice(0,10)),job_id=b.job_id?Number(b.job_id):null;
   if(!Number.isFinite(amount)||amount<=0||!category||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(spent_on)||(job_id!==null&&!Number.isSafeInteger(job_id)))return reply({ok:false,error:"Проверьте сумму, категорию и дату расхода."},400);
   const {data,error}=await db.from("finance_expenses").insert({amount,category,description,spent_on,job_id}).select().single();
   if(error)throw error;return reply({ok:true,expense:data});
  }
  if(action==="admin_delete_expense"){
   const id=Number(b.id);if(!Number.isSafeInteger(id))return reply({ok:false,error:"Неверный номер расхода."},400);
   const {error}=await db.from("finance_expenses").delete().eq("id",id);if(error)throw error;return reply({ok:true});
  }
  if(action==="admin_update_request_status"){
   const id=Number(b.id),status=String(b.status||"");
   if(!Number.isSafeInteger(id)||!["new","in_progress","completed","cancelled"].includes(status))return reply({ok:false,error:"Неверный статус заявки."},400);
   const {error}=await db.from("service_requests").update({status}).eq("id",id);if(error)throw error;return reply({ok:true});
  }
  if(action==="admin_delete_request"){
   const id=Number(b.id);
   if(!Number.isSafeInteger(id)||id<=0)return reply({ok:false,error:"Неверный номер заявки."},400);
   const {data,error}=await db.from("service_requests").delete().eq("id",id).select("id").maybeSingle();
   if(error)throw error;
   if(!data)return reply({ok:false,error:"Заявка не найдена или уже удалена."},404);
   return reply({ok:true});
  }
  if(action==="admin_moderate_review"){
   const id=Number(b.id),status=String(b.status||"");
   if(!Number.isSafeInteger(id)||!["approved","hidden"].includes(status))return reply({ok:false,error:"Неверное действие с отзывом."},400);
   const {error}=await db.from("job_reviews").update({status}).eq("id",id);if(error)throw error;return reply({ok:true});
  }
  if(action==="admin_send_warranty_reminders"){
   const today=new Date().toISOString().slice(0,10),until=addDays(today,30);
   const {data,error}=await db.from("jobs").select("id,job_title,warranty_end,clients(full_name)").gte("warranty_end",today).lte("warranty_end",until).order("warranty_end",{ascending:true});
   if(error)throw error;
   if(!data?.length)return reply({ok:true,message:"В ближайшие 30 дней гарантий не заканчивается."});
   const botToken=Deno.env.get("TELEGRAM_BOT_TOKEN")||"";
   if(!botToken)return reply({ok:false,error:"Уведомления Telegram пока не настроены."},503);
   const lines=data.slice(0,35).map((j:any)=>"• "+(j.clients?.full_name||"Клиент")+" — "+j.job_title+" — до "+j.warranty_end);
   const msg="🛡 VELTOR — гарантии, заканчивающиеся в ближайшие 30 дней\n\n"+lines.join("\n");
   const response=await fetch("https://api.telegram.org/bot"+botToken+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:7573920899,text:msg})});
   const result=await response.json();if(!response.ok||!result.ok)throw new Error("Не удалось отправить сообщение в Telegram");
   return reply({ok:true,message:"Список гарантий отправлен в ваш Telegram."});
  }
  if(action==="admin_dashboard"){
   const [{data:clients,error:ce},{data:jobs,error:je},{data:agreements,error:age},{data:masters,error:me},{data:reviews,error:re},{data:requests,error:qe}]=await Promise.all([
    db.from("clients").select("*").order("created_at",{ascending:false}),
    db.from("jobs").select(safeSelect).order("created_at",{ascending:false}),
    db.from("job_agreements").select("*"),
    db.from("masters").select("*").order("created_at",{ascending:false}),
    db.from("job_reviews").select("*,jobs(job_title,clients(full_name))").order("created_at",{ascending:false}).limit(200),
    db.from("service_requests").select("*").order("created_at",{ascending:false}).limit(100)
   ]);
   if(ce)throw ce;if(je)throw je;if(age)throw age;if(me)throw me;if(re)throw re;if(qe)throw qe;
   const jobsWithAgreements=(jobs||[]).map((j:any)=>({...j,agreement:(agreements||[]).find((a:any)=>a.job_id===j.id)||null}));
   const mastersWithPrivateUrls=await Promise.all((masters||[]).map(async(m:any)=>{let photo_url=null,document_url=null;if(m.photo_path){const {data}=await db.storage.from("master-private").createSignedUrl(m.photo_path,3600);photo_url=data?.signedUrl||null;}if(m.document_path){const {data}=await db.storage.from("master-private").createSignedUrl(m.document_path,3600);document_url=data?.signedUrl||null;}return {...m,photo_url,document_url};}));
   const requestsWithMedia=await Promise.all((requests||[]).map(async(r:any)=>{
    const media=Array.isArray(r.media_file_ids)?r.media_file_ids:[];
    r.media_file_ids=await Promise.all(media.map(async(m:any)=>{
     if(!m?.file_path)return m;
     const {data,error}=await db.storage.from("service-request-media").createSignedUrl(m.file_path,3600);
     return {...m,signed_url:error?null:data?.signedUrl||null};
    }));
    return r;
   }));
   return reply({ok:true,role:"admin",clients:clients||[],jobs:await photos(jobsWithAgreements),masters:mastersWithPrivateUrls,reviews:reviews||[],requests:requestsWithMedia});
  }
  if(action==="admin_create_master"){
   const full_name=String(b.full_name||"").trim().slice(0,160),phone=String(b.phone||"").trim().slice(0,40),specialty=String(b.specialty||"Другое").trim().slice(0,80);
   if(!full_name||!phone)return reply({ok:false,error:"Укажите имя и номер телефона мастера."},400);
   const {data,error}=await db.from("masters").insert({full_name,phone,specialty,is_active:true}).select().single();
   if(error)throw error;return reply({ok:true,master:data});
  }
  if(action==="admin_update_master"){
   const id=Number(b.id),full_name=String(b.full_name||"").trim().slice(0,160),phone=String(b.phone||"").trim().slice(0,40),specialty=String(b.specialty||"Другое").trim().slice(0,80);
   if(!Number.isSafeInteger(id)||!full_name||!phone)return reply({ok:false,error:"Проверьте имя, телефон и номер мастера."},400);
   const {data,error}=await db.from("masters").update({full_name,phone,specialty}).eq("id",id).select().maybeSingle();
   if(error)throw error;if(!data)return reply({ok:false,error:"Мастер не найден."},404);
   return reply({ok:true,master:data});
  }
  if(action==="admin_upload_master_file"){
   const id=Number(b.master_id),kind=String(b.kind||""),contentType=String(b.content_type||""),base64=String(b.base64||"");
   if(!Number.isSafeInteger(id)||!["photo","document"].includes(kind)||!base64||base64.length>7_000_000)return reply({ok:false,error:"Проверьте файл мастера. Максимальный размер — 5 МБ."},400);
   const allowed=kind==="photo"?["image/jpeg","image/png","image/webp"]:["image/jpeg","image/png","image/webp","application/pdf"];
   if(!allowed.includes(contentType))return reply({ok:false,error:"Формат файла не поддерживается."},400);
   const {data:master,error:masterError}=await db.from("masters").select("id,photo_path,document_path").eq("id",id).maybeSingle();
   if(masterError)throw masterError;if(!master)return reply({ok:false,error:"Мастер не найден."},404);
   const binary=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
   if(binary.byteLength>5*1024*1024)return reply({ok:false,error:"Файл больше 5 МБ."},400);
   const ext=contentType==="image/jpeg"?"jpg":contentType==="image/png"?"png":contentType==="image/webp"?"webp":"pdf";
   const path=id+"/"+kind+"-"+crypto.randomUUID()+"."+ext;
   const {error:uploadError}=await db.storage.from("master-private").upload(path,binary,{contentType,upsert:false});
   if(uploadError)throw uploadError;
   const column=kind==="photo"?"photo_path":"document_path",oldPath=master[column];
   const {error:updateError}=await db.from("masters").update({[column]:path}).eq("id",id);
   if(updateError){await db.storage.from("master-private").remove([path]);throw updateError;}
   if(oldPath)await db.storage.from("master-private").remove([oldPath]);
   return reply({ok:true,kind});
  }
  if(action==="admin_delete_master"){
   const id=Number(b.id);
   if(!Number.isSafeInteger(id))return reply({ok:false,error:"Неверный ID мастера."},400);
   const {data:master,error:masterError}=await db.from("masters").select("id,full_name,specialty,photo_path,document_path").eq("id",id).maybeSingle();
   if(masterError)throw masterError;
   if(!master)return reply({ok:false,error:"Мастер не найден."},404);
   const {error:snapshotError}=await db.from("jobs").update({master_name_snapshot:master.full_name,master_specialty_snapshot:master.specialty,master_id:null}).eq("master_id",id);
   if(snapshotError)throw snapshotError;
   const {data:deleted,error:deleteError}=await db.from("masters").delete().eq("id",id).select("id").maybeSingle();
   if(deleteError)throw deleteError;
   if(!deleted)return reply({ok:false,error:"Не удалось удалить мастера."},409);
   const paths=[master.photo_path,master.document_path].filter(Boolean);
   if(paths.length){
    const {error:storageError}=await db.storage.from("master-private").remove(paths);
    if(storageError)console.error("VELTOR_MASTER_FILE_CLEANUP",storageError);
   }
   return reply({ok:true,deleted:true,message:"Мастер полностью удалён. Старые работы и гарантии сохранены."});
  }
  if(action==="admin_set_master_active"){
   const id=Number(b.id),is_active=!!b.is_active;
   if(!Number.isSafeInteger(id))return reply({ok:false,error:"Неверный ID мастера."},400);
   const {data,error}=await db.from("masters").update({is_active}).eq("id",id).select().maybeSingle();
   if(error)throw error;if(!data)return reply({ok:false,error:"Мастер не найден."},404);
   return reply({ok:true,master:data});
  }
  if(action==="admin_create_client"){
   const full_name=String(b.full_name||"").trim(),phone=String(b.phone||"").trim();if(!full_name||!phone)return reply({ok:false,error:"Укажите имя и телефон клиента."},400);
   const {data,error}=await db.from("clients").insert({full_name,phone}).select().single();if(error)throw error;return reply({ok:true,client:data});
  }
  if(action==="admin_delete_client"){
   const id=Number(b.id);if(!Number.isSafeInteger(id))return reply({ok:false,error:"Неверный ID клиента."},400);
   const {data,error}=await db.from("clients").update({full_name:"Клиент (данные скрыты)",phone:"—",telegram_id:null}).eq("id",id).select().maybeSingle();if(error)throw error;if(!data)return reply({ok:false,error:"Клиент не найден."},404);
   return reply({ok:true,archived:true,message:"Данные клиента скрыты. Работы и гарантии сохранены."});
  }
  if(action==="admin_create_job"){
   const client_id=Number(b.client_id),job_title=String(b.job_title||"").trim(),start_date=String(b.start_date||""),days=Number(b.warranty_days);
   if(!Number.isSafeInteger(client_id)||!job_title||!/^\d{4}-\d{2}-\d{2}$/.test(start_date)||!Number.isInteger(days)||days<1||days>3650)return reply({ok:false,error:"Проверьте клиента, название, дату и срок гарантии."},400);
   const laborItems=Array.isArray(b.labor_items)?b.labor_items.map((x:any)=>({work_name:String(x.work_name||"").trim(),description:String(x.description||"").trim(),quantity:Number(x.quantity??1),unit_price:Number(x.unit_price??0)})).filter((x:any)=>x.work_name):[];
   if(laborItems.some((x:any)=>x.work_name.length>300||!Number.isFinite(x.quantity)||x.quantity<0||!Number.isFinite(x.unit_price)||x.unit_price<0))return reply({ok:false,error:"Проверьте список работ, количество и цену."},400);
   const labor=Array.isArray(b.labor_items)?laborItems.reduce((s:number,x:any)=>s+x.quantity*x.unit_price,0):Number(b.labor_cost||0);if(!Number.isFinite(labor)||labor<0)return reply({ok:false,error:"Некорректная стоимость работы."},400);
   const mats=Array.isArray(b.materials)?b.materials:[];const rows=mats.map((m:any)=>({material_name:String(m.material_name||"").trim(),quantity:Number(m.quantity??1),price:Number(m.price??0)}));
   if(rows.some((m:any)=>!m.material_name||!Number.isFinite(m.quantity)||m.quantity<0||!Number.isFinite(m.price)||m.price<0))return reply({ok:false,error:"Проверьте список материалов."},400);
   const total=rows.reduce((s:number,m:any)=>s+m.quantity*m.price,0);
   const material_buyer=String(b.material_buyer||"client"),trip_fee=Number(b.trip_fee||0),delivery_fee=Number(b.delivery_fee||0);
   if(!["master","client"].includes(material_buyer)||!Number.isInteger(delivery_fee)||delivery_fee<0||!Number.isInteger(trip_fee)||trip_fee<0||trip_fee>500000||(material_buyer==="master"&&(trip_fee<100000||trip_fee>500000))||(material_buyer==="client"&&trip_fee!==0))return reply({ok:false,error:"Если материалы покупает мастер, поездка должна составлять от 100 000 до 500 000 сум. Если клиент покупает материалы самостоятельно, поездка не оплачивается."},400);
   const master_id=b.master_id?Number(b.master_id):null,days_worked=Number(b.days_worked||1);if(master_id!==null&&!Number.isSafeInteger(master_id))return reply({ok:false,error:"Неверный мастер."},400);if(!Number.isInteger(days_worked)||days_worked<1||days_worked>3650)return reply({ok:false,error:"Укажите количество рабочих дней от 1 до 3650."},400);if(master_id!==null){const {data:master,error:masterError}=await db.from("masters").select("id,is_active").eq("id",master_id).maybeSingle();if(masterError)throw masterError;if(!master||!master.is_active)return reply({ok:false,error:"Выбранный мастер не найден или неактивен."},400);}
   const payload={client_id,master_id,days_worked,job_title,start_date,warranty_months:0,warranty_days:days,warranty_end:addDays(start_date,days),description:b.description?String(b.description):null,video_url:b.video_url?String(b.video_url).slice(0,2000):null,labor_cost:labor,materials_cost:total,third_party_interference:!!b.third_party_interference,third_party_notes:b.third_party_notes?String(b.third_party_notes):null,share_token:crypto.randomUUID().replaceAll("-","")};
   const {data:job,error}=await db.from("jobs").insert(payload).select().single();if(error)throw error;
   if(laborItems.length){const {error:li}=await db.from("labor_items").insert(laborItems.map((x:any)=>({...x,job_id:job.id})));if(li)throw li;}
   if(rows.length){const {error:me}=await db.from("materials").insert(rows.map((m:any)=>({...m,job_id:job.id})));if(me)throw me;}
   const agreed_total=labor+total+trip_fee+delivery_fee;
   const {error:agreementInsertError}=await db.from("job_agreements").insert({job_id:job.id,material_buyer,trip_fee,delivery_fee,labor_cost:labor,materials_cost:total,agreed_total});
   if(agreementInsertError)throw agreementInsertError;
   await db.from("warranty_history").insert({job_id:job.id,event_description:"Создана гарантийная запись"});
   const {data:full,error:fe}=await db.from("jobs").select(safeSelect).eq("id",job.id).single();if(fe)throw fe;const [result]=await photos([full]);return reply({ok:true,job:result});
  }
  if(action==="admin_delete_job"){
   const id=Number(b.id);if(!Number.isSafeInteger(id))return reply({ok:false,error:"Неверный номер гарантийной записи."},400);
   const {data:photosToRemove,error:pe}=await db.from("job_photos").select("file_path").eq("job_id",id);if(pe)throw pe;
   const paths=(photosToRemove||[]).map((x:any)=>x.file_path).filter(Boolean);
   if(paths.length){const {error:storageError}=await db.storage.from("job-photos").remove(paths);if(storageError)throw storageError;}
   const {error:reviewsError}=await db.from("job_reviews").delete().eq("job_id",id);if(reviewsError)throw reviewsError;
   const {error:expensesError}=await db.from("finance_expenses").update({job_id:null}).eq("job_id",id);if(expensesError)throw expensesError;
   for(const table of ["materials","warranty_history","job_photos"]){const {error}=await db.from(table).delete().eq("job_id",id);if(error)throw error;}
   const {data:deleted,error}=await db.from("jobs").delete().eq("id",id).select("id").maybeSingle();
   if(error)throw error;if(!deleted)return reply({ok:false,error:"Гарантийная запись не найдена."},404);
   return reply({ok:true,message:"Гарантийная запись удалена."});
  }
  if(action==="admin_update_job"){
   const id=Number(b.id);if(!Number.isSafeInteger(id))return reply({ok:false,error:"Неверный номер работы."},400);
   const days=Number(b.warranty_days),start=String(b.start_date||"");if(!/^\d{4}-\d{2}-\d{2}$/.test(start)||!Number.isInteger(days)||days<1||days>3650)return reply({ok:false,error:"Проверьте дату и срок гарантии."},400);
   const laborItems=Array.isArray(b.labor_items)?b.labor_items.map((x:any)=>({work_name:String(x.work_name||"").trim(),description:String(x.description||"").trim(),quantity:Number(x.quantity??1),unit_price:Number(x.unit_price??0)})).filter((x:any)=>x.work_name):[];
   if(laborItems.some((x:any)=>x.work_name.length>300||!Number.isFinite(x.quantity)||x.quantity<0||!Number.isFinite(x.unit_price)||x.unit_price<0))return reply({ok:false,error:"Проверьте список работ, количество и цену."},400);
   const labor=Array.isArray(b.labor_items)?laborItems.reduce((s:number,x:any)=>s+x.quantity*x.unit_price,0):Number(b.labor_cost||0);if(!Number.isFinite(labor)||labor<0)return reply({ok:false,error:"Некорректная стоимость."},400);
   const master_id=b.master_id?Number(b.master_id):null,days_worked=Number(b.days_worked||1);if(master_id!==null&&!Number.isSafeInteger(master_id))return reply({ok:false,error:"Неверный мастер."},400);if(!Number.isInteger(days_worked)||days_worked<1||days_worked>3650)return reply({ok:false,error:"Укажите количество рабочих дней от 1 до 3650."},400);if(master_id!==null){const {data:master,error:masterError}=await db.from("masters").select("id,is_active").eq("id",master_id).maybeSingle();if(masterError)throw masterError;if(!master||!master.is_active)return reply({ok:false,error:"Выбранный мастер не найден или неактивен."},400);}
   const materialsCost=Number(b.materials_cost||0);if(!Number.isFinite(materialsCost)||materialsCost<0)return reply({ok:false,error:"Некорректная стоимость материалов."},400);
   const patch={master_id,days_worked,job_title:String(b.job_title||"").trim(),description:b.description?String(b.description):null,video_url:b.video_url?String(b.video_url).slice(0,2000):null,start_date:start,warranty_days:days,warranty_months:0,warranty_end:addDays(start,days),labor_cost:labor,materials_cost:materialsCost,third_party_interference:!!b.third_party_interference,third_party_notes:b.third_party_notes?String(b.third_party_notes):null};
   const {error}=await db.from("jobs").update(patch).eq("id",id);if(error)throw error;
   if(Array.isArray(b.labor_items)){const {error:archiveLabor}=await db.from("labor_items").update({is_deleted:true}).eq("job_id",id).eq("is_deleted",false);if(archiveLabor)throw archiveLabor;if(laborItems.length){const {error:insertLabor}=await db.from("labor_items").insert(laborItems.map((x:any)=>({...x,job_id:id})));if(insertLabor)throw insertLabor;}}
   const {data:agreement,error:agreementError}=await db.from("job_agreements").select("id,labor_cost,materials_cost,trip_fee,delivery_fee").eq("job_id",id).maybeSingle();if(agreementError)throw agreementError;
   const deliveryFee=Number(b.delivery_fee??agreement?.delivery_fee??0);if(!Number.isInteger(deliveryFee)||deliveryFee<0)return reply({ok:false,error:"Некорректная стоимость доставки."},400);if(agreement&&(Number(agreement.labor_cost)!==labor||Number(agreement.materials_cost)!==materialsCost||Number(agreement.delivery_fee||0)!==deliveryFee)){const {error:agreementUpdateError}=await db.from("job_agreements").update({labor_cost:labor,materials_cost:materialsCost,delivery_fee:deliveryFee,agreed_total:labor+materialsCost+Number(agreement.trip_fee||0)+deliveryFee,terms_accepted:false,price_accepted:false,trip_accepted:false,delivery_accepted:false,market_price_accepted:false,accepted_at:null}).eq("id",agreement.id);if(agreementUpdateError)throw agreementUpdateError;}
   if(b.event_description)await db.from("warranty_history").insert({job_id:id,event_description:String(b.event_description).slice(0,1000)});
   return reply({ok:true});
  }
  if(action==="admin_add_history"){
   const job_id=Number(b.job_id),event_description=String(b.event_description||"").trim();if(!Number.isSafeInteger(job_id)||!event_description)return reply({ok:false,error:"Укажите работу и описание события."},400);
   const {data,error}=await db.from("warranty_history").insert({job_id,event_description}).select().single();if(error)throw error;return reply({ok:true,event:data});
  }
  if(action==="admin_replace_materials"){
   const job_id=Number(b.job_id),mats=Array.isArray(b.materials)?b.materials:[];if(!Number.isSafeInteger(job_id))return reply({ok:false,error:"Неверный номер работы."},400);
   const rows=mats.map((m:any)=>({job_id,material_name:String(m.material_name||"").trim(),quantity:Number(m.quantity??1),price:Number(m.price??0)}));
   if(rows.some((m:any)=>!m.material_name||!Number.isFinite(m.quantity)||m.quantity<0||!Number.isFinite(m.price)||m.price<0))return reply({ok:false,error:"Проверьте материалы."},400);
   const {error:del}=await db.from("materials").delete().eq("job_id",job_id);if(del)throw del;if(rows.length){const {error}=await db.from("materials").insert(rows);if(error)throw error;}
   const total=rows.reduce((s:number,m:any)=>s+m.quantity*m.price,0);const {error}=await db.from("jobs").update({materials_cost:total}).eq("id",job_id);if(error)throw error;
   const {data:job,error:jobError}=await db.from("jobs").select("labor_cost").eq("id",job_id).single();if(jobError)throw jobError;
   const {data:agreement,error:agreementError}=await db.from("job_agreements").select("id,trip_fee,delivery_fee,materials_cost").eq("job_id",job_id).maybeSingle();if(agreementError)throw agreementError;
   if(agreement){const {error:updateAgreementError}=await db.from("job_agreements").update({materials_cost:total,agreed_total:Number(job.labor_cost||0)+total+Number(agreement.trip_fee||0)+Number(agreement.delivery_fee||0),terms_accepted:false,price_accepted:false,trip_accepted:false,delivery_accepted:false,market_price_accepted:false,accepted_at:null}).eq("id",agreement.id);if(updateAgreementError)throw updateAgreementError;}
   return reply({ok:true,materials_cost:total});
  }
  if(action==="admin_upload_job_photo"){
   const job_id=Number(b.job_id),type=String(b.photo_type||""),ct=String(b.content_type||""),base64=String(b.base64||"");
   if(!Number.isSafeInteger(job_id)||!["before","after"].includes(type)||!["image/jpeg","image/png","image/webp"].includes(ct)||!base64)return reply({ok:false,error:"Разрешены JPG, PNG и WEBP."},400);
   const bin=atob(base64);if(bin.length>5*1024*1024)return reply({ok:false,error:"Фото должно быть не больше 5 МБ."},400);
   const bytes=Uint8Array.from(bin,c=>c.charCodeAt(0));const ext=ct==="image/jpeg"?"jpg":ct==="image/png"?"png":"webp";const path=job_id+"/"+type+"/"+crypto.randomUUID()+"."+ext;
   const {error:up}=await db.storage.from("job-photos").upload(path,bytes,{contentType:ct,upsert:false});if(up)throw up;
   const {data,error}=await db.from("job_photos").insert({job_id,photo_type:type,file_path:path}).select().single();if(error){await db.storage.from("job-photos").remove([path]);throw error;}
   const {data:signed}=await db.storage.from("job-photos").createSignedUrl(path,3600);return reply({ok:true,photo:{...data,signed_url:signed?.signedUrl||null}});
  }
  return reply({ok:false,error:"Неизвестное действие."},400);
 }catch(e){console.error("VELTOR_API_ERROR",e);return reply({ok:false,error:"Ошибка сервера. Проверьте подключение и повторите попытку."},500);}
});