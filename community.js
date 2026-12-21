// Wagaye community layer: sign-in, shared prices, votes, stars, comments, limits.
// Uses Supabase when config.js is filled in; otherwise a demo that saves on this phone.
(function () {
  const CFG = window.WAGAYE_CONFIG || {};
  const A = window.APP;
  if (!A) return;
  const $ = s => document.querySelector(s), esc = A.esc;
  const LIVE = !!(CFG.supabaseUrl && CFG.supabaseAnonKey && window.supabase);
  const WEIGHT = { user: 1, verified: 3, platinum: 10 };
  const LIMIT = { user: 5, verified: 10, platinum: Infinity, banned: 0 };
  const ROLE_NAME = { user: 'Member', verified: 'Gold star (verified)', platinum: 'Platinum (app team)', banned: 'Blocked' };
  const S = { me: null, prices: [], scores: {}, myVotes: {}, products: [], people: {}, quota: null, open: {}, sortBy: {}, ready: false };
  const fmt = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const day = d => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const addisDayStart = () => { const n = new Date(), u = n.getTime() + n.getTimezoneOffset() * 6e4, ad = new Date(u + 3 * 36e5); ad.setHours(0, 0, 0, 0); return new Date(ad.getTime() - 3 * 36e5 - n.getTimezoneOffset() * 6e4); };

  // ---------------- icons ----------------
  const I = {
    thumb: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3m0 11V11l4-9a3 3 0 0 1 3 3v4h5.3a2 2 0 0 1 2 2.3l-1.4 9a2 2 0 0 1-2 1.7z" fill="#f5c400" stroke="#5c4a00" stroke-width="1.5"/></svg>',
    gold: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 2l3 6.9 7.5.7-5.7 5 1.7 7.4L12 18l-6.5 4 1.7-7.4-5.7-5 7.5-.7z" fill="#f2b705" stroke="#8a6200" stroke-width="1.2"/></svg>',
    plat: '<svg viewBox="0 0 24 24" width="14" height="14"><defs><linearGradient id="pg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff"/><stop offset=".5" stop-color="#b8c4ce"/><stop offset="1" stop-color="#6f7f8c"/></linearGradient></defs><path d="M12 2l3 6.9 7.5.7-5.7 5 1.7 7.4L12 18l-6.5 4 1.7-7.4-5.7-5 7.5-.7z" fill="url(#pg)" stroke="#3d4a55" stroke-width="1.2"/></svg>',
    down: c => `<svg viewBox="0 0 24 24" width="13" height="13"><path d="M12 21L2 6h20z" fill="${c}" stroke="#0004" stroke-width="1"/></svg>`
  };
  const DOWN = { user: '#f5c400', verified: '#111', platinum: '#d7322a' };
  const roleBadge = r => r === 'platinum' ? I.plat : r === 'verified' ? I.gold : '';

  // ---------------- score helpers ----------------
  const sc = id => S.scores[id] || { up_user: 0, down_user: 0, up_verified: 0, down_verified: 0, up_platinum: 0, down_platinum: 0, comment_count: 0 };
  const points = s => (s.up_user - s.down_user) * WEIGHT.user + (s.up_verified - s.down_verified) * WEIGHT.verified + (s.up_platinum - s.down_platinum) * WEIGHT.platinum;
  function pills(id, full) {
    const s = sc(id), p = [];
    const pill = (n, icon, title) => n ? `<span class="wpl" title="${title}">${icon}${n}</span>` : '';
    p.push(pill(s.up_platinum, I.plat, 'Platinum approvals'), pill(s.up_verified, I.gold, 'Gold-star approvals'), pill(s.up_user, I.thumb, 'Members say the price is real'));
    p.push(pill(s.down_platinum, I.down(DOWN.platinum), 'Platinum says wrong'), pill(s.down_verified, I.down(DOWN.verified), 'Gold-star users say wrong'), pill(s.down_user, I.down(DOWN.user), 'Members say wrong'));
    if (full && s.comment_count) p.push(`<span class="wpl">💬${s.comment_count}</span>`);
    return p.join('');
  }
  const keyOf = i => typeof i.id === 'number' ? 'c:' + i.id : (i.pid ? 'p:' + i.pid : null);
  const pricesFor = k => S.prices.filter(p => p.item_key === k && !p.hidden);
  function best(list) {
    const ok = list.filter(p => points(sc(p.id)) >= 0);
    return (ok.length ? ok : list).slice().sort((a, b) => a.price - b.price || new Date(b.created_at) - new Date(a.created_at))[0];
  }

  // ---------------- backends ----------------
  let B;
  if (LIVE) {
    const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);
    const ok = r => { if (r.error) throw new Error(r.error.message); return r.data; };
    B = {
      mode: 'live',
      async session() { const { data } = await sb.auth.getSession(); const u = data.session && data.session.user; return u ? { id: u.id, email: u.email } : null; },
      onAuth(cb) { sb.auth.onAuthStateChange(() => cb()); },
      async sendCode(email, captchaToken) { ok(await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname, captchaToken: captchaToken || undefined } })); },
      async verify(email, code) { ok(await sb.auth.verifyOtp({ email, token: code, type: 'email' })); },
      async signOut() { await sb.auth.signOut(); },
      async load(uid) {
        const [pr, scs, pd, pe] = await Promise.all([
          sb.from('prices').select('id,item_key,price,unit,source,shop_name,location,note,photo_url,user_id,created_at,comments_off,hidden').order('created_at', { ascending: false }).limit(3000),
          sb.from('price_scores').select('*').limit(3000),
          sb.from('products').select('id,name,am,cat,store,unit,description,photo_url,user_id,created_at,hidden').order('created_at', { ascending: false }).limit(2000),
          sb.from('profiles').select('id,display_name,role').limit(5000)]);
        const out = { prices: ok(pr), scores: ok(scs), products: ok(pd), people: ok(pe), myVotes: [], quota: null };
        if (uid) { out.myVotes = ok(await sb.from('votes').select('price_id,value').eq('user_id', uid)); out.quota = ok(await sb.rpc('my_quota')); }
        return out;
      },
      async upload(dataUrl, uid) {
        const blob = await (await fetch(dataUrl)).blob(), path = `${uid}/${Date.now()}.jpg`;
        ok(await sb.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg' }));
        return sb.storage.from('photos').getPublicUrl(path).data.publicUrl;
      },
      async addProduct(row) { return ok(await sb.from('products').insert(row).select('id').single()).id; },
      async addPrice(row) { ok(await sb.from('prices').insert(row)); },
      async vote(id, v, uid) { if (!v) ok(await sb.from('votes').delete().eq('price_id', id).eq('user_id', uid)); else ok(await sb.from('votes').upsert({ price_id: id, user_id: uid, value: v }, { onConflict: 'price_id,user_id' })); },
      async comments(id) { return ok(await sb.from('comments').select('id,body,user_id,created_at').eq('price_id', id).order('created_at')); },
      async addComment(id, body) { ok(await sb.from('comments').insert({ price_id: id, body })); },
      async commentsOff(id, off) { ok(await sb.from('prices').update({ comments_off: off }).eq('id', id)); },
      async report(priceId, commentId, reason, uid) { ok(await sb.from('reports').insert({ price_id: priceId || null, comment_id: commentId || null, reason, user_id: uid })); },
      async delPrice(id) { ok(await sb.from('prices').delete().eq('id', id)); },
      async delComment(id) { ok(await sb.from('comments').delete().eq('id', id)); },
      async hidePrice(id, h) { ok(await sb.from('prices').update({ hidden: h }).eq('id', id)); },
      async setName(uid, n) { ok(await sb.from('profiles').update({ display_name: n }).eq('id', uid)); },
      async setRole(email, role) { return ok(await sb.rpc('set_role', { target_email: email, new_role: role })); },
      async openReports() { return ok(await sb.rpc('open_reports')); }
    };
  } else {
    // ---------- demo backend (this phone only) ----------
    const K = 'wg_demo_v1';
    const now = () => new Date().toISOString();
    let db;
    try { db = JSON.parse(localStorage.getItem(K)); } catch (e) { db = null; }
    if (!db) {
      const t = (h) => new Date(Date.now() - h * 36e5).toISOString();
      db = {
        seq: 100, me: null,
        users: [{ id: 'd1', email: 'abebe@demo', display_name: 'Abebe', role: 'user' }, { id: 'd2', email: 'sara@demo', display_name: 'Sara (contractor)', role: 'verified' }, { id: 'd3', email: 'team@wagaye', display_name: 'Wagaye team', role: 'platinum' }, { id: 'd4', email: 'meron@demo', display_name: 'Meron', role: 'user' }],
        products: [],
        prices: [
          { id: 1, item_key: 'c:173', price: 2150, unit: 'quintal', source: 'Local retailer', shop_name: 'Ayele building materials', location: 'Kaliti', note: 'PPC, Derba. Cash price.', user_id: 'd1', created_at: t(5), comments_off: false, hidden: false },
          { id: 2, item_key: 'c:173', price: 2300, unit: 'quintal', source: 'Merkato', shop_name: '', location: 'Merkato, Atkilt Tera side', note: '', user_id: 'd4', created_at: t(30), comments_off: false, hidden: false },
          { id: 3, item_key: 'c:166', price: 6000, unit: 'm³', source: 'Other', shop_name: 'Dump truck (ገልባጭ) driver', location: 'Delivered to Ayat', note: 'Full truck of 16 m³', user_id: 'd2', created_at: t(48), comments_off: true, hidden: false },
          { id: 4, item_key: 'c:68', price: 850, unit: '', source: 'Merkato', shop_name: 'Hassen tools', location: 'Merkato', note: 'Iron Shark 5 m', user_id: 'd1', created_at: t(20), comments_off: false, hidden: false }],
        votes: [{ price_id: 1, user_id: 'd2', value: 1, voter_role: 'verified' }, { price_id: 1, user_id: 'd3', value: 1, voter_role: 'platinum' }, { price_id: 1, user_id: 'd4', value: 1, voter_role: 'user' }, { price_id: 2, user_id: 'd1', value: -1, voter_role: 'user' }, { price_id: 3, user_id: 'd3', value: 1, voter_role: 'platinum' }, { price_id: 4, user_id: 'd4', value: 1, voter_role: 'user' }],
        comments: [{ id: 1, price_id: 1, user_id: 'd4', body: 'Confirmed, I bought 10 quintals there yesterday.', created_at: t(3) }, { id: 2, price_id: 2, user_id: 'd1', body: 'It is cheaper in Kaliti this week.', created_at: t(10) }],
        reports: []
      };
    }
    const save = () => { try { localStorage.setItem(K, JSON.stringify(db)); } catch (e) { } };
    const me = () => db.users.find(u => u.id === db.me) || null;
    const role = () => (me() || {}).role || 'anon';
    const used = () => { const d0 = addisDayStart(); return db.prices.concat(db.comments).filter(x => x.user_id === db.me && new Date(x.created_at) >= d0).length; };
    const limitCheck = () => { const r = role(); if (r === 'anon') throw new Error('Please sign in first'); if (r === 'banned') throw new Error('Your account is blocked'); if (used() >= LIMIT[r]) throw new Error(`Daily limit reached (${LIMIT[r]} posts and comments per day). Try again tomorrow.`); };
    const pending = {};
    B = {
      mode: 'demo', db,
      async session() { const u = me(); return u ? { id: u.id, email: u.email } : null; },
      onAuth() { },
      async sendCode(email) { pending[email.toLowerCase()] = '123456'; },
      async verify(email, code) {
        if (code !== '123456') throw new Error('Wrong code. In demo mode the code is 123456.');
        email = email.toLowerCase(); let u = db.users.find(x => x.email === email);
        if (!u) { u = { id: 'u' + (++db.seq), email, display_name: email.split('@')[0].slice(0, 40), role: 'user' }; db.users.push(u); }
        db.me = u.id; save();
      },
      async signOut() { db.me = null; save(); },
      async load() {
        const scores = db.prices.map(p => { const v = db.votes.filter(x => x.price_id === p.id); const c = (val, r) => v.filter(x => x.value === val && x.voter_role === r).length; return { price_id: p.id, up_user: c(1, 'user'), down_user: c(-1, 'user'), up_verified: c(1, 'verified'), down_verified: c(-1, 'verified'), up_platinum: c(1, 'platinum'), down_platinum: c(-1, 'platinum'), comment_count: db.comments.filter(x => x.price_id === p.id && !x.hidden).length }; });
        const r = role();
        return { prices: db.prices.filter(p => !p.hidden || p.user_id === db.me || r === 'platinum'), scores, products: db.products.filter(p => !p.hidden || r === 'platinum'), people: db.users.map(({ id, display_name, role }) => ({ id, display_name, role })), myVotes: db.votes.filter(v => v.user_id === db.me), quota: db.me ? { role: r, used: used(), limit: r === 'platinum' ? null : LIMIT[r] } : null };
      },
      async upload(dataUrl) { return dataUrl; },
      async addProduct(row) { const r = role(); if (r === 'anon') throw new Error('Please sign in first'); if (r === 'banned') throw new Error('Your account is blocked'); if (r !== 'platinum' && used() >= LIMIT[r]) throw new Error(`Daily limit reached (${LIMIT[r]} per day).`); const id = ++db.seq; db.products.push(Object.assign({ id, user_id: db.me, created_at: now(), hidden: false }, row)); save(); return id; },
      async addPrice(row) { if (role() !== 'platinum') limitCheck(); if (!(row.price > 0)) throw new Error('Enter a price'); db.prices.push(Object.assign({ id: ++db.seq, user_id: db.me, created_at: now(), comments_off: false, hidden: false }, row)); save(); },
      async vote(id, v) {
        const r = role(); if (r === 'anon' || r === 'banned') throw new Error('You cannot vote');
        if ((db.prices.find(p => p.id === id) || {}).user_id === db.me) throw new Error('You cannot vote on your own price');
        db.votes = db.votes.filter(x => !(x.price_id === id && x.user_id === db.me));
        if (v) db.votes.push({ price_id: id, user_id: db.me, value: v, voter_role: r }); save();
      },
      async comments(id) { return db.comments.filter(c => c.price_id === id && (!c.hidden || role() === 'platinum')); },
      async addComment(id, body) { if (role() !== 'platinum') limitCheck(); if ((db.prices.find(p => p.id === id) || {}).comments_off) throw new Error('Comments are turned off for this price'); db.comments.push({ id: ++db.seq, price_id: id, user_id: db.me, body, created_at: now() }); save(); },
      async commentsOff(id, off) { const p = db.prices.find(x => x.id === id), r = role(); if (!(r === 'platinum' || (r === 'verified' && p.user_id === db.me))) throw new Error('Only gold-star and platinum users can turn comments off'); p.comments_off = off; save(); },
      async report(priceId, commentId, reason) {
        if (db.reports.some(x => x.user_id === db.me && x.price_id === priceId && x.comment_id === commentId)) throw new Error('You already reported this');
        db.reports.push({ price_id: priceId, comment_id: commentId, user_id: db.me, reason, created_at: now() });
        if (priceId && new Set(db.reports.filter(x => x.price_id === priceId).map(x => x.user_id)).size >= 5) db.prices.find(p => p.id === priceId).hidden = true; save();
      },
      async delPrice(id) { db.prices = db.prices.filter(p => p.id !== id); save(); },
      async delComment(id) { db.comments = db.comments.filter(c => c.id !== id); save(); },
      async hidePrice(id, h) { if (role() !== 'platinum') throw new Error('Only platinum'); db.prices.find(p => p.id === id).hidden = h; save(); },
      async setName(uid, n) { me().display_name = n; save(); },
      async setRole(email, nr) { if (role() !== 'platinum') throw new Error('Only the platinum user can do this'); const u = db.users.find(x => x.email === email.toLowerCase().trim()); if (!u) return 'No user with that email (they must sign in once first)'; if (u.role === 'platinum') return 'Platinum users can only be changed in the database'; u.role = nr; save(); return 'Done'; },
      async openReports() { const g = {}; db.reports.forEach(r => { const k = r.price_id + '|' + r.comment_id; (g[k] = g[k] || { price_id: r.price_id, comment_id: r.comment_id, reports: 0, reasons: [] }).reports++; g[k].reasons.push(r.reason); }); return Object.values(g).map(x => Object.assign(x, { reasons: x.reasons.join(' | ') })); },
      demoActAs(r) { const u = me(); if (u) { u.role = r; save(); } }
    };
  }

  // ---------------- data load ----------------
  async function reload(soft) {
    try {
      const s = await B.session(); S.me = s;
      const d = await B.load(s && s.id);
      S.prices = d.prices; S.scores = {}; d.scores.forEach(x => S.scores[x.price_id] = x);
      S.products = d.products; S.people = {}; d.people.forEach(p => S.people[p.id] = p);
      S.myVotes = {}; (d.myVotes || []).forEach(v => S.myVotes[v.price_id] = v.value); S.quota = d.quota;
      S.ready = true;
    } catch (e) { S.err = e.message; }
    A.refresh(); renderMe();
    if (A.openItem()) renderDetail(A.openItem());
  }
  const myRole = () => (S.me && S.people[S.me.id] && S.people[S.me.id].role) || (S.quota && S.quota.role) || 'anon';
  const who = id => S.people[id] || { display_name: 'someone', role: 'user' };
  function need(fn) { return async (...a) => { if (!S.me) { A.toast('Sign in first – opening the Me tab'); A.closeDetail(); A.tab('vAbout'); return; } try { await fn(...a); } catch (e) { A.toast(e.message || 'Something went wrong'); } }; }

  // ---------------- community products as catalog items ----------------
  function products() {
    return S.products.map(p => {
      const l = pricesFor('p:' + p.id), b = l.length ? best(l) : null;
      const d = new Date(p.created_at), pad = n => String(n).padStart(2, '0');
      return {
        id: 'p' + p.id, pid: p.id, community: 1, name: p.name, am: p.am || '', cat: A.cats()[p.cat] ? p.cat : 'other', store: p.store || 'other', unit: p.unit || '',
        desc: p.description || '', img: p.photo_url || '', imgs: [], price: b ? fmt(b.price) : '—', pmin: b ? +b.price : 0, by: p.user_id,
        added: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`,
        srcnote: 'Added by the Wagaye community', alt: [['Search Jiji for this item', 'compare', 'https://jiji.com.et/search?query=' + encodeURIComponent(p.name)]],
        hay: [p.name, p.am, p.description, p.store, p.cat, 'community'].join(' ').toLowerCase()
      };
    });
  }

  // ---------------- card badge (small, under the product) ----------------
  function cardBadge(i) {
    const k = keyOf(i); if (!k) return '';
    const l = pricesFor(k); if (!l.length) return '';
    const b = best(l), where = b.location || b.shop_name || b.source;
    return `<div class="wcb"><span class="wbest">Best found ${fmt(b.price)} Br</span><span class="wwhere">${esc(where)}${l.length > 1 ? ` · ${l.length} prices` : ''}</span><span class="wpls">${pills(b.id)}</span></div>`;
  }

  // ---------------- product detail: prices people found ----------------
  function priceRow(p, isBest) {
    const u = who(p.user_id), mine = S.me && p.user_id === S.me.id, r = myRole(), v = S.myVotes[p.id] || 0, s = sc(p.id), open = S.open[p.id];
    const canOff = (r === 'platinum') || (r === 'verified' && mine);
    const myIcon = r === 'platinum' ? I.plat : r === 'verified' ? I.gold : I.thumb, myDown = I.down(DOWN[r] || DOWN.user);
    return `<div class="wr${isBest ? ' wbestrow' : ''}${p.hidden ? ' whid' : ''}" data-id="${p.id}">
      <div class="wtop"><b class="wp">${fmt(p.price)} Br${p.unit ? ` <small>/ ${esc(p.unit)}</small>` : ''}</b>${isBest ? '<span class="wtag">Best price</span>' : ''}${p.hidden ? '<span class="wtag wred">Hidden</span>' : ''}</div>
      <div class="wm">📍 ${esc([p.shop_name, p.location].filter(Boolean).join(' · ') || 'Location not given')} · ${esc(p.source)}</div>
      ${p.note ? `<div class="wn">${esc(p.note)}</div>` : ''}${p.photo_url ? `<img class="wph" src="${esc(p.photo_url)}" alt="Price photo" loading="lazy">` : ''}
      <div class="wby">by ${esc(u.display_name)} ${roleBadge(u.role)} · ${day(p.created_at)}</div>
      <div class="wv"><button class="wvb${v === 1 ? ' on' : ''}" data-act="up" aria-label="Price is real">${myIcon}<span>Real</span></button><button class="wvb${v === -1 ? ' on' : ''}" data-act="down" aria-label="Price is wrong">${myDown}<span>Wrong</span></button>
        <span class="wpls">${pills(p.id)}</span>
        <button class="wl" data-act="cm">💬 ${s.comment_count || ''}</button></div>
      <div class="wx">${mine ? '<button class="wl" data-act="del">Delete</button>' : '<button class="wl" data-act="rep">Report</button>'}${canOff ? `<button class="wl" data-act="off">${p.comments_off ? 'Turn comments on' : 'Turn comments off'}</button>` : ''}${r === 'platinum' ? `<button class="wl" data-act="hide">${p.hidden ? 'Unhide' : 'Hide'}</button>` : ''}</div>
      <div class="wc" ${open ? '' : 'hidden'}>${p.comments_off ? '<p class="fine">Comments are turned off for this price.</p>' : ''}<div class="wcl" id="wcl${p.id}">${open ? '<p class="fine">Loading…</p>' : ''}</div>
        ${p.comments_off ? '' : `<form class="wcf"><input maxlength="500" placeholder="${S.me ? 'Add a comment' : 'Sign in to comment'}" aria-label="Comment"><button class="btn">Send</button></form>`}</div></div>`;
  }
  function renderDetail(i) {
    const box = document.getElementById('community'); if (!box) return;
    const k = keyOf(i);
    if (!k) { box.innerHTML = `<div class="wg"><h4>Share with Wagaye</h4><p class="fine">This item is only on your phone. Share it so others can see the price and where you found it.</p><button class="btn pri" id="wshare">Share this item publicly</button></div>`; $('#wshare').onclick = need(() => shareLocal(i)); return; }
    const l = pricesFor(k), b = l.length ? best(l) : null, mode = S.sortBy[k] || 'best';
    const sorted = l.slice().sort(mode === 'new' ? (x, y) => new Date(y.created_at) - new Date(x.created_at) : (x, y) => (x === b ? -1 : y === b ? 1 : x.price - y.price));
    box.innerHTML = `<div class="wg"><div class="wgh"><h4>Prices people found${l.length ? ` (${l.length})` : ''}</h4>${l.length > 1 ? `<button class="wl" id="wsort">${mode === 'new' ? 'Newest first' : 'Best first'} ⇅</button>` : ''}</div>
      ${l.length ? sorted.map(p => priceRow(p, p === b)).join('') : `<p class="fine">No one has shared a price yet. Be the first.</p>`}
      <button class="btn pri" id="wadd">＋ Add a price you found</button>
      <form class="wpf" id="wpf" hidden novalidate>
        <div class="two"><label>Price (Birr)*<input id="wpp" type="number" inputmode="decimal" min="0" step="any" required></label><label>Per<input id="wpu" value="${esc(i.unit || '')}" placeholder="piece, bag, m³…"></label></div>
        <label>Where<select id="wps"><option>Merkato</option><option>Local retailer</option><option>Online</option><option>Other</option></select></label>
        <label>Shop name<input id="wpsh" maxlength="120" placeholder="e.g. Ayele building materials"></label>
        <label>Location – where you found it<input id="wpl" maxlength="160" placeholder="e.g. Kaliti, near the bus station"></label>
        <label>Note<input id="wpn" maxlength="500" placeholder="Brand, size, cash or bank price…"></label>
        <label class="wfile">📷 Photo of the price (optional)<input type="file" id="wpf1" accept="image/*"></label>
        <p class="fine" id="wquota"></p>
        <div class="acts"><button class="btn pri" type="submit">Post price</button><button class="btn" type="button" id="wcancel">Cancel</button></div></form></div>`;
    $('#wsort') && ($('#wsort').onclick = () => { S.sortBy[k] = mode === 'new' ? 'best' : 'new'; renderDetail(i); });
    $('#wadd').onclick = need(() => { $('#wpf').hidden = false; $('#wadd').hidden = true; $('#wquota').textContent = quotaText(); $('#wpp').focus(); });
    $('#wcancel').onclick = () => { $('#wpf').hidden = true; $('#wadd').hidden = false; };
    let photo = '';
    $('#wpf1').onchange = async e => { const f = e.target.files[0]; if (f) { try { photo = await A.shrink(f); A.toast('Photo added'); } catch (er) { A.toast('Could not read that photo'); } } };
    $('#wpf').onsubmit = need(async e => {
      e.preventDefault(); const pr = parseFloat($('#wpp').value);
      if (!(pr > 0)) { $('#wpp').focus(); return A.toast('Enter the price you found'); }
      const row = { item_key: k, price: pr, unit: $('#wpu').value.trim(), source: $('#wps').value, shop_name: $('#wpsh').value.trim(), location: $('#wpl').value.trim(), note: $('#wpn').value.trim() };
      if (photo) row.photo_url = await B.upload(photo, S.me.id);
      await B.addPrice(row); A.toast('Price posted – thank you'); await reload();
    });
    box.querySelectorAll('.wr').forEach(el => {
      const id = +el.dataset.id, p = S.prices.find(x => x.id === id);
      el.querySelectorAll('[data-act]').forEach(btn => btn.onclick = need(async () => {
        const a = btn.dataset.act;
        if (a === 'up' || a === 'down') { const want = a === 'up' ? 1 : -1; await B.vote(id, S.myVotes[id] === want ? 0 : want, S.me.id); await reload(); }
        else if (a === 'cm') { S.open[id] = !S.open[id]; renderDetail(i); if (S.open[id]) loadComments(id, i); }
        else if (a === 'off') { await B.commentsOff(id, !p.comments_off); A.toast(p.comments_off ? 'Comments turned on' : 'Comments turned off'); await reload(); }
        else if (a === 'hide') { await B.hidePrice(id, !p.hidden); await reload(); }
        else if (a === 'del') { if (!btn.dataset.sure) { btn.dataset.sure = 1; btn.textContent = 'Tap again to delete'; return; } await B.delPrice(id); A.toast('Deleted'); await reload(); }
        else if (a === 'rep') { await B.report(id, null, 'Reported from app', S.me.id); A.toast('Reported – thanks. 5 reports hide a post for review.'); }
      }));
      const f = el.querySelector('.wcf');
      f && (f.onsubmit = need(async e => { e.preventDefault(); const t = f.querySelector('input').value.trim(); if (!t) return; await B.addComment(id, t); f.querySelector('input').value = ''; await reload(); S.open[id] = true; renderDetail(i); loadComments(id, i); }));
      if (S.open[id]) loadComments(id, i);
    });
  }
  async function loadComments(id, i) {
    const box = document.getElementById('wcl' + id); if (!box) return;
    try {
      const cs = await B.comments(id);
      box.innerHTML = cs.length ? cs.map(c => { const u = who(c.user_id), mine = S.me && c.user_id === S.me.id; return `<div class="wcm"><b>${esc(u.display_name)}</b> ${roleBadge(u.role)} <span class="fine">${day(c.created_at)}</span><div>${esc(c.body)}</div>${mine || myRole() === 'platinum' ? `<button class="wl" data-c="${c.id}">Delete</button>` : ''}</div>`; }).join('') : '<p class="fine">No comments yet.</p>';
      box.querySelectorAll('[data-c]').forEach(b => b.onclick = need(async () => { await B.delComment(+b.dataset.c); await reload(); S.open[id] = true; renderDetail(i); loadComments(id, i); }));
    } catch (e) { box.innerHTML = `<p class="fine">${esc(e.message)}</p>`; }
  }
  const quotaText = () => { const q = S.quota; if (!q) return ''; if (q.limit == null) return 'Platinum: no daily limit.'; return `Today: ${q.used} of ${q.limit} posts and comments used.`; };

  // ---------------- share a new item publicly ----------------
  async function shareNew(o) {
    if (!S.me) throw new Error('Sign in on the Me tab to share publicly');
    const photo = o.img ? await B.upload(o.img, S.me.id) : null;
    const id = await B.addProduct({ name: o.name, am: o.am || null, cat: o.cat, store: o.store, unit: o.unit || null, description: o.note || null, photo_url: photo });
    await B.addPrice({ item_key: 'p:' + id, price: o.pmin, unit: o.unit || '', source: o.src === 'Local retailer' ? 'Local retailer' : 'Merkato', shop_name: o.shop || '', location: o.location || '', note: '' });
    await reload(); return id;
  }
  async function shareLocal(i) { await shareNew(i); A.removeLocal(i.id); A.toast('Shared on Wagaye'); A.closeDetail(); }

  // ---------------- Me tab ----------------
  let captcha = '', sentTo = '', human = null;
  function renderMe() {
    const box = document.getElementById('me'); if (!box) return;
    const demo = B.mode === 'demo', r = myRole(), u = S.me && S.people[S.me.id];
    let h = demo ? `<div class="wdemo"><b>Demo mode.</b> Votes, comments and stars are saved on this phone only. Connect your Supabase project (see SETUP-GUIDE.txt) to make them shared with everyone.</div>` : '';
    if (S.err) h += `<p class="fine" style="color:var(--red)">Could not reach Wagaye: ${esc(S.err)}</p>`;
    if (!S.me) {
      if (!human) { const a = 2 + Math.floor(Math.random() * 7), b = 1 + Math.floor(Math.random() * 8); human = { a, b }; }
      h += `<form class="af" id="wsi" novalidate><h2>Sign in to Wagaye</h2><p class="fine">Sign in to post prices, vote and comment. We email you a sign-in link – no password.</p>
        <label>Email<input id="wem" type="email" autocomplete="email" required value="${esc(sentTo)}"></label>
        ${CFG.turnstileSiteKey && LIVE ? '<div id="wts"></div>' : `<label>Are you human? What is ${human.a} + ${human.b}?<input id="whu" inputmode="numeric" required></label>`}
        <div id="wcodebox" ${sentTo ? '' : 'hidden'}>${demo ? '' : `<div class="wdemo"><b>Check your email (${esc(sentTo)}).</b> Open it on this phone and tap <b>"Confirm email address"</b> or <b>"Log in"</b> – Wagaye opens and you're signed in. Can't find it? Look in Spam/Promotions.</div>`}<label>${demo ? '6-digit code (demo: 123456)' : 'Or, if your email shows a 6-digit code, type it here'}<input id="wcode" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></label></div>
        <div class="acts"><button class="btn pri" type="submit" id="wsib">${sentTo ? 'Sign in' : 'Send sign-in link'}</button>${sentTo ? '<button class="btn" type="button" id="wre">Use another email</button>' : ''}</div></form>`;
    } else {
      const q = S.quota, pct = q && q.limit ? Math.min(100, q.used / q.limit * 100) : 0;
      h += `<div class="wme"><div class="wmeh"><div><div class="fine">Signed in as</div><h2>${esc(u ? u.display_name : S.me.email)} ${roleBadge(r)}</h2><div class="fine">${esc(S.me.email)} · ${ROLE_NAME[r] || r}</div></div><button class="btn" id="wso">Sign out</button></div>
        <form class="wnm" id="wnm"><input id="wnmi" maxlength="40" value="${esc(u ? u.display_name : '')}" aria-label="Display name"><button class="btn">Save name</button></form>
        ${q ? `<div class="wq"><div class="fine">${quotaText()}</div>${q.limit ? `<div class="wqb"><i style="width:${pct}%"></i></div>` : ''}</div>` : ''}
        <div class="wkey"><b>How votes work</b><div>${I.thumb} member says the price is real (1 point) · ${I.gold} gold-star verified user (3 points) · ${I.plat} platinum – checked hands-on by the app team (10 points)</div><div>Wrong-price votes: ${I.down(DOWN.user)} member · ${I.down(DOWN.verified)} gold star · ${I.down(DOWN.platinum)} platinum</div><div>Limits: members 5, gold star 10 posts + comments a day; platinum no limit.</div></div>
        ${demo ? `<div class="wdemo"><b>Demo: try each role</b> <div class="seg">${['user', 'verified', 'platinum'].map(x => `<button class="btn${r === x ? ' pri' : ''}" data-role="${x}">${x === 'user' ? 'Member' : x === 'verified' ? 'Gold star' : 'Platinum'}</button>`).join('')}</div></div>` : ''}
        ${r === 'platinum' ? `<div class="wadm"><h3>${I.plat} Platinum tools</h3><form id="wrl" class="wrl"><input id="wrle" type="email" placeholder="User's email" required><select id="wrlr"><option value="verified">Give gold star</option><option value="user">Make normal member</option><option value="banned">Block user</option></select><button class="btn pri">Apply</button></form><div id="wrep"><p class="fine">Loading reports…</p></div></div>` : ''}</div>`;
    }
    box.innerHTML = h;
    if (!S.me) {
      if (CFG.turnstileSiteKey && LIVE) loadTurnstile();
      $('#wre') && ($('#wre').onclick = () => { sentTo = ''; renderMe(); });
      $('#wsi').onsubmit = async e => {
        e.preventDefault(); const em = $('#wem').value.trim().toLowerCase();
        if (!/^\S+@\S+\.\S+$/.test(em) && !(B.mode === 'demo' && em.includes('@'))) return A.toast('Enter a valid email');
        try {
          if (!sentTo || sentTo !== em) {
            if (!(CFG.turnstileSiteKey && LIVE)) { if (+$('#whu').value !== human.a + human.b) { human = null; renderMe(); return A.toast('Wrong answer – try the new question'); } }
            else if (!captcha) return A.toast('Please complete the human check');
            await B.sendCode(em, captcha); sentTo = em; renderMe(); A.toast('Email sent – open it and tap the link'); return;
          }
          if (!$('#wcode').value.trim()) return A.toast('Open the email and tap the link, or type the code');
          await B.verify(em, $('#wcode').value.trim()); sentTo = ''; human = null; A.toast('Welcome to Wagaye'); await reload();
        } catch (er) { A.toast(er.message); }
      };
    } else {
      $('#wso').onclick = async () => { await B.signOut(); S.me = null; await reload(); };
      $('#wnm').onsubmit = need(async e => { e.preventDefault(); const n = $('#wnmi').value.trim(); if (n.length < 2) return A.toast('Name too short'); await B.setName(S.me.id, n); A.toast('Name saved'); await reload(); });
      box.querySelectorAll('[data-role]').forEach(b => b.onclick = async () => { B.demoActAs(b.dataset.role); await reload(); A.toast('Now acting as ' + b.textContent); });
      if ($('#wrl')) {
        $('#wrl').onsubmit = need(async e => { e.preventDefault(); const m = await B.setRole($('#wrle').value, $('#wrlr').value); A.toast(m); await reload(); });
        B.openReports().then(rs => {
          const el = $('#wrep'); if (!el) return;
          el.innerHTML = rs.length ? '<h4>Reported posts</h4>' + rs.map(x => { const p = S.prices.find(y => y.id === x.price_id); return `<div class="wcm"><b>${x.reports} report(s)</b> · ${p ? `${fmt(p.price)} Br on ${esc(p.item_key)} by ${esc(who(p.user_id).display_name)}` : 'comment #' + x.comment_id}<div class="fine">${esc(x.reasons)}</div>${p ? `<button class="wl" data-hide="${p.id}">${p.hidden ? 'Unhide' : 'Hide post'}</button>` : ''}</div>`; }).join('') : '<p class="fine">No reported posts.</p>';
          el.querySelectorAll('[data-hide]').forEach(b => b.onclick = need(async () => { const p = S.prices.find(y => y.id === +b.dataset.hide); await B.hidePrice(p.id, !p.hidden); await reload(); }));
        }).catch(er => { const el = $('#wrep'); if (el) el.innerHTML = `<p class="fine">${esc(er.message)}</p>`; });
      }
    }
  }
  function loadTurnstile() {
    const go = () => window.turnstile && $('#wts') && window.turnstile.render('#wts', { sitekey: CFG.turnstileSiteKey, callback: t => captcha = t });
    if (window.turnstile) return go();
    if (!document.getElementById('tsjs')) { const s = document.createElement('script'); s.id = 'tsjs'; s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; s.onload = go; document.head.appendChild(s); }
  }

  // ---------------- expose ----------------
  window.WG = {
    cardBadge, renderDetail, products, shareNew, signedIn: () => !!S.me, mode: () => B.mode,
    hasPrices: i => { const k = keyOf(i); return k ? pricesFor(k).length : 0; }
  };
  if (!LIVE && CFG.supabaseUrl) A.toast('Could not load Supabase – running in demo mode');
  B.onAuth(() => reload());
  reload();
})();
