/* Label — offline shell.
   Caches the app and its CDN libraries so it opens with no signal.
   Your data never comes through here: items, PLUs and the calendar live in
   localStorage, which works offline anyway. This is only about the app
   itself loading when you're standing in a walk-in with no bars.          */
/* BUMP THIS ON EVERY DEPLOY.
   It was hard-coded to "label-v1" forever while the shell was served
   cache-first, and activate only deletes caches whose name DIFFERS from this
   one. So the name never changed, the old cache was never dropped, and a phone
   went on serving the first index.html it ever saw — every update invisible
   until you cleared site data. The comment next to the fetch handler said the
   shell "barely changes", which was wrong the day it was written. */
const CACHE = "catcaddy-v155.10-2026-12-06";
const SHELL = [
  "./",
  "./index.html",
  "./logo.png",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-maskable-512.png",
  // v151.7: the manifest now points at versioned icon URLs so Chrome refetches
  // them and rebuilds the home-screen icon from the real maskable PNG (a phone
  // had fallen back to the plain icon → One UI's light legacy plate). Cache
  // keys include the query, so precache these exact URLs too. Bump the ?v here
  // and in manifest.json together ONLY when the icon art actually changes.
  "./icon-192.png?v=151.7",
  "./icon-512.png?v=151.7",
  "./icon-maskable-512.png?v=151.7",
  "./cat-idle.webp",
  "./cat_no_obvious_headshake.gif",
  "./cat_smile_instant.gif",
  "https://cdnjs.cloudflare.com/ajax/libs/html5-qrcode/2.3.8/html5-qrcode.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/jsbarcode/3.11.5/JsBarcode.all.min.js"
];

const CDN_WAIT = 3000;   // v155.8: 8 s -> 3 s. Max wait for an uncached shell library
                        // (only matters with bars but no data: real offline fails at once)

/* v155.8: an update must never LOSE a file the phone already had.
   Every ship makes a new cache; activate then deletes the old one. If the
   phone updated somewhere with weak signal, a file that failed to download
   (the two CDN libraries above all) went missing from the new cache, and every
   later open with no data sat on a blank screen waiting for it. Now a file
   that won't download is copied over from the previous cache instead.
   The app document itself is different: an old index.html in a new cache
   would make the page reload itself forever (the updater sees the new build
   name). So if the document can't be fetched, the install fails and the old
   worker keeps running; the browser simply tries the update again later. */
const MUST_FETCH = ["./", "./index.html"];
self.addEventListener("install", e=>{
  e.waitUntil((async ()=>{
    const c = await caches.open(CACHE);
    const olds = (await caches.keys()).filter(k=> k !== CACHE);
    const fromOld = async u=>{
      for(const k of olds){
        try{ const hit = await (await caches.open(k)).match(u); if(hit){ await c.put(u, hit); return true; } }catch(_){}
      }
      return false;
    };
    await Promise.all(SHELL.map(async u=>{
      const own = !/^https?:/.test(u);
      try{
        // v155.4: our own files past the browser/GitHub-Pages HTTP cache
        await c.add(own ? new Request(u, { cache:"reload" }) : u);
      }catch(err){
        if(MUST_FETCH.indexOf(u) >= 0) throw err;      // keep the old worker; retry later
        await fromOld(u);                               // keep last version's copy
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", e=>{
  e.waitUntil(
    caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k))))
      .then(()=>self.clients.claim())
      // v155.4: tell open windows which build this worker carries; a page on an
      // older build reloads itself at a safe moment (index.html, "UPDATES APPLY
      // THEMSELVES"). Same build -> nothing happens.
      .then(()=>self.clients.matchAll({ type:"window", includeUncontrolled:true }))
      .then(ws=>ws.forEach(w=>{ try{ w.postMessage({ type:"catcaddy-sw", cache:CACHE }); }catch(_){} }))
      .catch(()=>{})
  );
});

self.addEventListener("fetch", e=>{
  const req = e.request;
  if(req.method !== "GET") return;                    // never cache sync POSTs

  const url = new URL(req.url);
  // Apps Script + flyer data: network first, fall back to the last good copy
  if(url.hostname.includes("script.google") || url.hostname.includes("wishabi")){
    e.respondWith(
      fetch(req).then(r=>{
        const copy = r.clone();
        caches.open(CACHE).then(c=>c.put(req, copy));
        return r;
      }).catch(()=>caches.match(req))
    );
    return;
  }
  // The app DOCUMENT (index.html / navigations). v155.4: CACHE-FIRST.
  //  - Was network-first with a 3 s wait: on weak signal every launch sat on a
  //    blank screen for 3 s before the cached copy was used.
  //  - Now the cached shell is handed back at once, and the newest index.html is
  //    fetched behind it ({cache:"reload"}, past the HTTP cache) to refresh the
  //    cache for next time.
  //  - A new BUILD still arrives the same session: every ship bumps CACHE, so
  //    reg.update() finds a new sw.js, it installs (precaching the new
  //    index.html), activates and claims the page; the page then reloads itself
  //    at a safe moment (see "UPDATES APPLY THEMSELVES" in index.html).
  //  - Nothing cached yet (very first open): straight from the network.
  //  Everything else same-origin (icons/images) stays cache-first for an
  //  instant launch. Your DB still rides the Apps Script branch above.
  if(url.origin === location.origin){
    const isDoc = req.mode === "navigate"
               || url.pathname.endsWith("/")
               || url.pathname.endsWith("index.html");
    if(isDoc){
      e.respondWith((async ()=>{
        const net = fetch(req.url, { cache: "reload" }).then(r=>{
          if(r && r.ok){
            const copy = r.clone();
            return caches.open(CACHE).then(c=> c.put("./index.html", copy)).then(()=> r, ()=> r);
          }
          return r;
        });
        const cached = await caches.match("./index.html")
          .then(h=> h || caches.match(req))
          .then(h=> h || caches.match("./"));
        if(cached){
          e.waitUntil(net.catch(()=>{}));      // refresh the cached copy behind the launch
          return cached;
        }
        return net.catch(()=> Response.error());
      })());
      return;
    }
    e.respondWith(
      caches.match(req).then(hit=>{
        const fresh = fetch(req).then(r=>{
          if(r.ok){
            const copy = r.clone();
            caches.open(CACHE).then(c=>c.put(req, copy));
          }
          return r;
        // v151.6: offline + not cached → fail cleanly. Never hand back index.html
        // for an image or the manifest: Chrome would read that HTML as the app's
        // icon/manifest during its update check and could flag a "changed" app.
        }).catch(()=> hit || Response.error());
        return hit || fresh;
      })
    );
    return;
  }

  // CDN libraries are versioned in their URL, so those really don't change.
  // v155.4: the two shell libraries block the page while they load. If one
  // isn't cached yet and the signal is bad, stop waiting after CDN_WAIT (the
  // app opens without it this time) while the download carries on and is
  // cached for the next launch. A failure is a clean network error now -- it
  // used to hand back index.html, which a <script> then choked on.
  e.respondWith(
    caches.match(req).then(hit=>{
      if(hit) return hit;
      // v155.8: a <script> tag asks in no-cors mode and gets an "opaque" answer
      // (ok is always false), so a library missing from the cache was NEVER
      // stored again at run time -- it stayed missing until the next ship's
      // install. Ask cdnjs in cors mode instead (it allows it): a real, cacheable
      // answer, and one a script tag accepts.
      const cdn = url.hostname.includes("cdnjs");
      const f = (cdn ? fetch(req.url, { mode:"cors", credentials:"omit" }) : fetch(req)).then(r=>{
        if(r.ok && cdn){
          const copy = r.clone();
          return caches.open(CACHE).then(c=>c.put(req, copy)).then(()=> r, ()=> r);
        }
        return r;
      });
      e.waitUntil(f.catch(()=>{}));
      if(SHELL.indexOf(req.url) < 0) return f.catch(()=> Response.error());
      return Promise.race([f, new Promise(res=> setTimeout(()=> res(Response.error()), CDN_WAIT))])
        .catch(()=> Response.error());
    })
  );
});

/* v153: PUSH NOTIFICATIONS (Firebase Cloud Messaging).
   There's no firebase-messaging-sw.js: the Sheet sends a small payload
   { data:{title, body, view, tag} } through FCM and THIS worker shows it.
   Every push must show a notification (iPhone revokes push permission from a
   page that receives pushes silently), so a payload we can't read still shows
   a plain "CatCaddy" one. Watches mirror the phone's notification; keep titles
   short (the Sheet clips them). */
self.addEventListener("push", e=>{
  let p = {};
  try{ p = e.data ? e.data.json() : {}; }
  catch(_){ try{ p = { data:{ body: e.data ? e.data.text() : "" } }; }catch(__){ p = {}; } }
  const d = (p && p.data) || {}, n = (p && p.notification) || {};
  const title = String(d.title || n.title || "CatCaddy");
  const opts = {
    body: String(d.body || n.body || ""),
    tag: String(d.tag || n.tag || "catcaddy"),
    renotify: true,
    icon: "./icon-192.png",
    data: { view: String(d.view || "") }
  };
  // v155.1: tell any open CatCaddy window, so it pulls that board right away
  const kind = String(d.kind || "");
  e.waitUntil(Promise.all([
    self.registration.showNotification(title, opts),
    self.clients.matchAll({ type:"window", includeUncontrolled:true })
      .then(ws=>ws.forEach(w=>{ try{ w.postMessage({ type:"catcaddy-push", kind, view:String(d.view||"") }); }catch(_){} }))
      .catch(()=>{})
  ]));
});

// Tap → bring CatCaddy forward on the right tab (or open it there).
self.addEventListener("notificationclick", e=>{
  e.notification.close();
  const view = (e.notification.data && e.notification.data.view) || "";
  e.waitUntil((async ()=>{
    const scope = self.registration.scope;
    const wins = await self.clients.matchAll({ type:"window", includeUncontrolled:true });
    const w = wins.find(c=> c.url && c.url.indexOf(scope) === 0);
    if(w){
      try{ await w.focus(); }catch(_){}
      w.postMessage({ type:"catcaddy-open", view });
      return;
    }
    await self.clients.openWindow(scope + (view ? "?open=" + encodeURIComponent(view) : ""));
  })());
});
