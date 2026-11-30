/* Dugar Portfolio 2.6 - on-device encryption, API-key vault and biometric unlock.
 * Nothing in this file talks to any server.
 *
 *  Secure.crypto  AES-GCM-256 with a PBKDF2-SHA256 (310 000 rounds) passphrase key; passphrase envelopes for
 *                 encrypted backup files (optionally gzip-compressed before encryption).
 *  Secure.vault   the API-key vault: a random data key (DEK) encrypts the secrets; the DEK itself is wrapped
 *                 by the passphrase key and, optionally, by a key derived from the fingerprint / face credential
 *                 (WebAuthn PRF extension, where the browser supports it). Stored in localStorage 'fp_secure_v1'.
 *                 While unlocked the DEK lives only in memory; reload or "Lock" forgets it.
 *  Secure.bio     WebAuthn platform authenticator (fingerprint / Face ID / Windows Hello), userVerification
 *                 'required'. Device-bound record in localStorage 'fp_bio_v1' (never in backups). The assertion is
 *                 checked on the device: challenge, origin, rpId hash, user-present + user-verified flags and,
 *                 when the browser exposed the public key at enrolment, the signature itself.
 *                 Biometrics are always an add-on: the app PIN / vault passphrase keeps working as the fallback.
 */
(function () {
  'use strict';
  var SECURE_KEY = 'fp_secure_v1', BIO_KEY = 'fp_bio_v1';
  var ITER = 310000;
  var cr = window.crypto || window.msCrypto;
  var subtle = cr && cr.subtle;
  var te = new TextEncoder(), td = new TextDecoder();

  // ---------- encoding helpers ----------
  function u8(x) { return x instanceof Uint8Array ? x : new Uint8Array(x); }
  function b64(buf) {
    var a = u8(buf), s = '', CH = 0x8000;
    for (var i = 0; i < a.length; i += CH) s += String.fromCharCode.apply(null, a.subarray(i, i + CH));
    return btoa(s);
  }
  function unb64(s) { var bin = atob(String(s || '')), a = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a; }
  function b64url(buf) { return b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function unb64url(s) { s = String(s || '').replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return unb64(s); }
  function rand(n) { var a = new Uint8Array(n); cr.getRandomValues(a); return a; }
  function concat(a, b) { a = u8(a); b = u8(b); var o = new Uint8Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; }
  function eq(a, b) { a = u8(a); b = u8(b); if (a.length !== b.length) return false; var d = 0; for (var i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }
  function need() { if (!subtle) throw new Error('Encryption needs a secure page (https or localhost) and a modern browser'); }
  function sha256(bytes) { return subtle.digest('SHA-256', u8(bytes)); }
  function sha256Hex(str) { return sha256(te.encode(str)).then(function (h) { return Array.prototype.map.call(new Uint8Array(h), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }); }

  // ---------- AES-GCM ----------
  function deriveKey(pass, salt, iter) {
    need();
    return subtle.importKey('raw', te.encode(String(pass)), { name: 'PBKDF2' }, false, ['deriveKey']).then(function (k) {
      return subtle.deriveKey({ name: 'PBKDF2', salt: u8(salt), iterations: iter || ITER, hash: 'SHA-256' }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    });
  }
  function importAes(raw) { need(); return subtle.importKey('raw', u8(raw), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']); }
  function aesEnc(key, bytes) {
    var iv = rand(12);
    return subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, u8(bytes)).then(function (ct) { return { iv: b64(iv), ct: b64(ct) }; });
  }
  function aesDec(key, box) {
    return subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct)).then(function (pt) { return new Uint8Array(pt); });
  }
  // gzip when the browser can (backups with documents get much smaller); plain otherwise
  function streamThrough(bytes, ctor) {
    var s = new Blob([bytes]).stream().pipeThrough(ctor);
    return new Response(s).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }
  function gzip(bytes) { if (typeof CompressionStream === 'undefined') return Promise.resolve(null); return streamThrough(bytes, new CompressionStream('gzip')).catch(function () { return null; }); }
  function gunzip(bytes) { if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('This browser cannot unpack compressed backups')); return streamThrough(bytes, new DecompressionStream('gzip')); }

  // Passphrase envelope: { fmt:'dugar-enc', v:1, alg, kdf, iter, salt, iv, ct, z } (z = 'gzip' when compressed)
  function encryptText(text, pass, meta) {
    if (!pass || String(pass).length < 8) return Promise.reject(new Error('Use a passphrase of at least 8 characters'));
    var salt = rand(16), raw = te.encode(String(text));
    return Promise.all([deriveKey(pass, salt, ITER), gzip(raw)]).then(function (r) {
      var z = r[1] && r[1].length < raw.length ? r[1] : null;
      return aesEnc(r[0], z || raw).then(function (box) {
        return Object.assign({ fmt: 'dugar-enc', v: 1, alg: 'AES-GCM-256', kdf: 'PBKDF2-SHA256', iter: ITER, salt: b64(salt), iv: box.iv, ct: box.ct, z: z ? 'gzip' : '' }, meta || {});
      });
    });
  }
  function decryptText(env, pass) {
    if (!isEnvelope(env)) return Promise.reject(new Error('Not an encrypted Dugar Portfolio file'));
    return deriveKey(pass, unb64(env.salt), env.iter || ITER).then(function (k) { return aesDec(k, env); })
      .catch(function () { throw new Error('Wrong passphrase (or the file is damaged)'); })
      .then(function (pt) { return env.z === 'gzip' ? gunzip(pt) : pt; })
      .then(function (pt) { return td.decode(pt); });
  }
  function isEnvelope(o) { return !!(o && typeof o === 'object' && o.fmt === 'dugar-enc' && o.ct && o.iv && o.salt); }

  // ---------- API-key vault ----------
  // record: { v:1, created, iter, salt, wp:{iv,ct} (DEK under passphrase key), wb:{cred,salt,iv,ct}? (DEK under biometric PRF key), d:{iv,ct} }
  var mem = { dek: null, raw: null, data: null };
  function readRec() { try { var r = JSON.parse(localStorage.getItem(SECURE_KEY) || 'null'); return r && r.v && r.wp && r.d ? r : null; } catch (e) { return null; } }
  function writeRec(r) { localStorage.setItem(SECURE_KEY, JSON.stringify(r)); }
  function emptyData() { return { keys: [], dropbox: {} }; }
  function normData(d) { d = d && typeof d === 'object' ? d : {}; if (!Array.isArray(d.keys)) d.keys = []; if (!d.dropbox || typeof d.dropbox !== 'object') d.dropbox = {}; return d; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  var listeners = [];
  function emit() { listeners.forEach(function (f) { try { f(vaultApi.isUnlocked()); } catch (e) { } }); }
  function openWithRaw(raw, rec) {
    return importAes(raw).then(function (dek) {
      return aesDec(dek, rec.d).then(function (pt) {
        mem.dek = dek; mem.raw = u8(raw); mem.data = normData(JSON.parse(td.decode(pt))); emit(); return true;
      });
    });
  }
  var vaultApi = {
    exists: function () { return !!readRec(); },
    isUnlocked: function () { return !!mem.dek; },
    hasBio: function () { var r = readRec(), b = bioApi.info(); return !!(r && r.wb && b && r.wb.cred === b.id); },
    onChange: function (f) { listeners.push(f); },
    setup: function (pass) {
      if (readRec()) return Promise.reject(new Error('A key vault already exists'));
      if (!pass || String(pass).length < 8) return Promise.reject(new Error('Use a passphrase of at least 8 characters'));
      var raw = rand(32), salt = rand(16);
      return Promise.all([deriveKey(pass, salt, ITER), importAes(raw)]).then(function (k) {
        return Promise.all([aesEnc(k[0], raw), aesEnc(k[1], te.encode(JSON.stringify(emptyData())))]).then(function (b) {
          writeRec({ v: 1, created: Date.now(), iter: ITER, salt: b64(salt), wp: b[0], d: b[1] });
          mem.dek = k[1]; mem.raw = raw; mem.data = emptyData(); emit(); return true;
        });
      });
    },
    unlock: function (pass) {
      var rec = readRec(); if (!rec) return Promise.reject(new Error('No key vault on this device yet'));
      return deriveKey(pass, unb64(rec.salt), rec.iter || ITER).then(function (kek) { return aesDec(kek, rec.wp); })
        .catch(function () { throw new Error('Wrong passphrase'); })
        .then(function (raw) { return openWithRaw(raw, rec); });
    },
    // fingerprint / face: works only when the credential supports PRF and was linked to this vault
    unlockWithBio: function () {
      var rec = readRec(); if (!rec || !rec.wb) return Promise.reject(new Error('Fingerprint unlock is not linked to the key vault'));
      return bioApi.verify({ prfSalt: unb64(rec.wb.salt) }).then(function (r) {
        if (!r.prf) throw new Error('This browser did not return the fingerprint key; use the passphrase');
        return prfKey(r.prf).then(function (k) { return aesDec(k, rec.wb); }).catch(function () { throw new Error('Fingerprint key did not match; use the passphrase'); });
      }).then(function (raw) { return openWithRaw(raw, rec); });
    },
    lock: function () { mem.dek = null; mem.raw = null; mem.data = null; emit(); },
    get: function () { if (!mem.data) throw new Error('Key vault is locked'); return clone(mem.data); },
    put: function (data) {
      if (!mem.dek) return Promise.reject(new Error('Key vault is locked'));
      var rec = readRec(); if (!rec) return Promise.reject(new Error('Key vault missing'));
      data = normData(clone(data));
      return aesEnc(mem.dek, te.encode(JSON.stringify(data))).then(function (box) { rec.d = box; rec.updated = Date.now(); writeRec(rec); mem.data = data; emit(); return true; });
    },
    changePassphrase: function (pass) {
      if (!mem.raw) return Promise.reject(new Error('Unlock the key vault first'));
      if (!pass || String(pass).length < 8) return Promise.reject(new Error('Use a passphrase of at least 8 characters'));
      var rec = readRec(), salt = rand(16);
      return deriveKey(pass, salt, ITER).then(function (kek) { return aesEnc(kek, mem.raw); }).then(function (box) { rec.salt = b64(salt); rec.iter = ITER; rec.wp = box; writeRec(rec); return true; });
    },
    // link / unlink the fingerprint credential (needs the vault unlocked + PRF support)
    linkBio: function () {
      if (!mem.raw) return Promise.reject(new Error('Unlock the key vault first'));
      var b = bioApi.info(); if (!b) return Promise.reject(new Error('Turn on fingerprint / Face ID unlock first (Security)'));
      var salt = rand(32);
      return bioApi.verify({ prfSalt: salt }).then(function (r) {
        if (!r.prf) throw new Error('This browser / device cannot derive a key from the fingerprint (WebAuthn PRF). The passphrase stays in use.');
        return prfKey(r.prf).then(function (k) { return aesEnc(k, mem.raw); }).then(function (box) {
          var rec = readRec(); rec.wb = { cred: b.id, salt: b64(salt), iv: box.iv, ct: box.ct }; writeRec(rec); return true;
        });
      });
    },
    unlinkBio: function () { var rec = readRec(); if (rec && rec.wb) { delete rec.wb; writeRec(rec); } },
    // the encrypted record as-is (for encrypted backups: it stays protected by its own passphrase)
    exportRecord: function () { var r = readRec(); if (!r) return null; r = clone(r); delete r.wb; return r; },
    importRecord: function (r) {
      if (!r || !r.v || !r.wp || !r.d || !r.salt) throw new Error('Not a key-vault record');
      r = clone(r); delete r.wb; writeRec(r); vaultApi.lock(); return true;
    },
    reset: function () { localStorage.removeItem(SECURE_KEY); vaultApi.lock(); }
  };
  function prfKey(prfOut) {
    return subtle.importKey('raw', u8(prfOut), 'HKDF', false, ['deriveKey']).then(function (k) {
      return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: te.encode('dugar-portfolio-vault'), info: te.encode('dek-wrap-v1') }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    });
  }

  // ---------- biometric unlock (WebAuthn platform authenticator) ----------
  function bioRec() { try { var r = JSON.parse(localStorage.getItem(BIO_KEY) || 'null'); return r && r.id ? r : null; } catch (e) { return null; } }
  function rpId() { return location.hostname; }
  function hasWebAuthn() { return !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create && navigator.credentials.get && window.isSecureContext); }
  function friendly(e) {
    var n = e && e.name;
    if (n === 'NotAllowedError') return 'Fingerprint / Face ID was cancelled or timed out';
    if (n === 'InvalidStateError') return 'This device already has a credential for the app';
    if (n === 'NotSupportedError') return 'This device does not offer fingerprint / Face ID to websites';
    if (n === 'SecurityError') return 'Biometrics need the app opened from its https address';
    return (e && e.message) || 'Fingerprint / Face ID failed';
  }
  // DER ECDSA signature -> raw r||s (64 bytes) for WebCrypto
  function derToRaw(der) {
    der = u8(der);
    if (der[0] !== 0x30) return der;
    var i = 2; if (der[1] & 0x80) i = 2 + (der[1] & 0x7f);
    function int() { if (der[i] !== 0x02) throw new Error('bad sig'); var len = der[i + 1]; var v = der.subarray(i + 2, i + 2 + len); i += 2 + len; while (v.length > 32 && v[0] === 0) v = v.subarray(1); var o = new Uint8Array(32); o.set(v, 32 - v.length); return o; }
    var r = int(), s = int(); return concat(r, s);
  }
  var bioApi = {
    info: bioRec,
    enrolled: function () { return !!bioRec(); },
    // true when the device has a fingerprint / face / PIN-backed platform authenticator usable by websites
    supported: function () {
      if (!hasWebAuthn()) return Promise.resolve(false);
      var f = window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable;
      if (!f) return Promise.resolve(false);
      return f.call(window.PublicKeyCredential).catch(function () { return false; });
    },
    enrol: function (opts) {
      opts = opts || {};
      if (!hasWebAuthn()) return Promise.reject(new Error('This browser does not support fingerprint / Face ID for websites'));
      var uid = rand(16), challenge = rand(32);
      var pub = {
        rp: { name: 'Dugar Portfolio', id: rpId() },
        user: { id: uid, name: opts.userName || 'dugar-portfolio', displayName: opts.displayName || 'Dugar Portfolio (this device)' },
        challenge: challenge,
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged', requireResidentKey: false },
        timeout: 60000, attestation: 'none',
        extensions: { prf: {} }
      };
      var old = bioRec();
      if (old) pub.excludeCredentials = [{ type: 'public-key', id: unb64url(old.id), transports: ['internal'] }];
      return navigator.credentials.create({ publicKey: pub }).then(function (cred) {
        if (!cred) throw new Error('No credential created');
        var resp = cred.response, pk = null, alg = -7;
        try { if (resp.getPublicKey) { var k = resp.getPublicKey(); if (k) pk = b64(k); } } catch (e) { pk = null; }
        try { if (resp.getPublicKeyAlgorithm) alg = resp.getPublicKeyAlgorithm(); } catch (e) { }
        var ext = {}; try { ext = cred.getClientExtensionResults() || {}; } catch (e) { }
        var rec = { id: b64url(cred.rawId), pk: pk, alg: alg, rpId: rpId(), created: Date.now(), prf: !!(ext.prf && ext.prf.enabled) };
        localStorage.setItem(BIO_KEY, JSON.stringify(rec));
        return rec;
      }, function (e) { throw new Error(friendly(e)); });
    },
    // resolves { ok:true, prf?:Uint8Array } after on-device checks; rejects with a readable message
    verify: function (opts) {
      opts = opts || {};
      var rec = bioRec(); if (!rec) return Promise.reject(new Error('Fingerprint / Face ID is not set up'));
      if (!hasWebAuthn()) return Promise.reject(new Error('This browser does not support fingerprint / Face ID'));
      var challenge = rand(32);
      var pub = { challenge: challenge, rpId: rec.rpId || rpId(), allowCredentials: [{ type: 'public-key', id: unb64url(rec.id), transports: ['internal', 'hybrid'] }], userVerification: 'required', timeout: 60000 };
      if (opts.prfSalt) pub.extensions = { prf: { eval: { first: u8(opts.prfSalt) } } };
      return navigator.credentials.get({ publicKey: pub }).then(function (a) {
        if (!a) throw new Error('No response from the authenticator');
        var r = a.response, cdjRaw = u8(r.clientDataJSON), auth = u8(r.authenticatorData), cd;
        try { cd = JSON.parse(td.decode(cdjRaw)); } catch (e) { throw new Error('Bad authenticator response'); }
        if (cd.type !== 'webauthn.get') throw new Error('Bad authenticator response type');
        if (cd.challenge !== b64url(challenge)) throw new Error('Authenticator answered a different challenge');
        if (cd.origin !== location.origin) throw new Error('Authenticator origin mismatch');
        if (b64url(a.rawId) !== rec.id) throw new Error('Unexpected credential');
        if (auth.length < 37) throw new Error('Bad authenticator data');
        var flags = auth[32];
        if (!(flags & 0x01)) throw new Error('User presence not confirmed');
        if (!(flags & 0x04)) throw new Error('Fingerprint / face was not verified');
        return sha256(te.encode(rec.rpId || rpId())).then(function (h) {
          if (!eq(new Uint8Array(h), auth.subarray(0, 32))) throw new Error('Authenticator is for a different site');
          if (!rec.pk) return true;
          return sha256(cdjRaw).then(function (cdh) {
            var signed = concat(auth, new Uint8Array(cdh)), sig = u8(r.signature);
            if (rec.alg === -257) return subtle.importKey('spki', unb64(rec.pk), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']).then(function (k) { return subtle.verify('RSASSA-PKCS1-v1_5', k, sig, signed); });
            return subtle.importKey('spki', unb64(rec.pk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']).then(function (k) { return subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, derToRaw(sig), signed); });
          });
        }).then(function (ok) {
          if (!ok) throw new Error('Fingerprint signature check failed');
          var out = { ok: true }, ext = {};
          try { ext = a.getClientExtensionResults() || {}; } catch (e) { }
          if (ext.prf && ext.prf.results && ext.prf.results.first) out.prf = u8(ext.prf.results.first);
          return out;
        });
      }, function (e) { throw new Error(friendly(e)); });
    },
    remove: function () { localStorage.removeItem(BIO_KEY); vaultApi.unlinkBio(); }
  };

  window.Secure = {
    crypto: { encryptText: encryptText, decryptText: decryptText, isEnvelope: isEnvelope, sha256Hex: sha256Hex, b64: b64, unb64: unb64, b64url: b64url, rand: rand, ITER: ITER },
    vault: vaultApi,
    bio: bioApi
  };
})();
