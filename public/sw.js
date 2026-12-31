// Obsah webů ani původní fotografie neukládáme do cache.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
const photos=new Map();
self.addEventListener("fetch",event=>{
  const url=new URL(event.request.url);
  if (event.request.method!=="POST" || url.origin!==self.location.origin || url.pathname!=="/share-photo") return;
  event.respondWith((async()=>{
    const photo=(await event.request.formData()).get("photo");
    const id=crypto.randomUUID();
    photos.clear();
    if (photo instanceof File && photo.size<=25*1024*1024 && /^image\/(jpeg|png|webp)$/.test(photo.type)) {
      photos.set(id,{photo,expires:Date.now()+60000});
      setTimeout(()=>photos.delete(id),60000);
    }
    return Response.redirect(self.location.origin+"/#photo="+id,303);
  })());
});
self.addEventListener("message",event=>{
  const id=event.data?.photo;
  if (!event.ports[0] || !id || event.origin!==self.location.origin) return;
  const item=photos.get(id);
  photos.delete(id);
  event.ports[0].postMessage(item?.expires>Date.now()?item.photo:null);
});
