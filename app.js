/* ==== js/db.js ==== */
/*!
 * db.js - Couche de données partagée (IndexedDB, repli localStorage) pour LivraisonManager.
 * Aucune dépendance externe. Toutes les pages incluent ce fichier avant leur script propre.
 */
(function (global) {
  "use strict";

  var STORAGE_KEY = "lm_data_v1";

  // -----------------------------------------------------------------------
  // Utilitaires
  // -----------------------------------------------------------------------

  function uid(prefix) {
    return (prefix || "id") + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function normalizeStr(s) {
    if (!s) return "";
    return s.toString().trim().toLowerCase()
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // retire les accents
      .replace(/\s+/g, " ");
  }

  // Date du jour au format "YYYY-MM-DD", en heure LOCALE (pas UTC). new Date().toISOString()
  // convertit en UTC, ce qui décale la date d'un jour pendant plusieurs heures chaque jour dans
  // tout fuseau horaire en avance sur UTC (ex : la France, en UTC+1 ou +2) : entre minuit et 1h
  // ou 2h du matin, "aujourd'hui" était donc en réalité encore la veille en UTC.
  function todayISO() {
    var d = new Date();
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }

  function fmtEUR(n) {
    n = Number(n) || 0;
    return n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
  }

  function fmtNum(n) {
    return Number(n || 0).toLocaleString("fr-FR");
  }

  function fmtDate(iso) {
    if (!iso) return "—";
    var d = new Date(iso + (iso.length === 10 ? "T00:00:00" : ""));
    if (isNaN(d.getTime())) return iso;
    return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
  }

  // Formate un numéro de ticket de réparation en référence lisible (ex. 7 -> "TCK-0007").
  function fmtTicketRef(n) {
    if (n === undefined || n === null || n === "") return "—";
    var s = String(Math.trunc(Number(n)));
    while (s.length < 4) s = "0" + s;
    return "TCK-" + s;
  }

  // -----------------------------------------------------------------------
  // Chargement / sauvegarde
  // -----------------------------------------------------------------------

  var DEFAULT_DATA = {
    version: 1,
    entrepots: [],
    livreurs: [],
    vehicules: [],
    materiels: [],
    livraisons: [],
    importBatches: [],
    // Annuaire des clients (livrés) et suivi des retards signalés sur les entrées du journal des
    // livraisons (import Excel ou saisie manuelle, page Analyse). Un retard est rattaché à une
    // entrée précise du journal (livraisonId) et porte le nombre de livraisons en retard sur
    // cette entrée ainsi que la liste des clients concernés (clients: [{clientId, tempsRetard,
    // justifications}], chaque client rattaché à l'annuaire avec son propre temps de retard et
    // jusqu'à 3 justificatifs choisis dans la liste de référence motifsRetard, page Annexes).
    clients: [],
    retards: [],
    primesTiers: [],
    primesAjustements: [],
    ticketsReparation: [],
    // Journal d'activité (page Historique) : trace des ajouts/modifications/suppressions
    // effectués sur les entités de l'application (livreurs, clients, véhicules...), alimenté via
    // DB.logHistorique(page, action, description). Purement informatif — sa suppression (ligne
    // par ligne, depuis la page Historique) n'affecte jamais les données réelles.
    historique: [],
    settings: { entrepriseName: "Ma société de livraison", nextTicketNumber: 1 },
    // Listes de référence personnalisables depuis la page Annexes (catégories de matériel, types
    // de véhicules, parties contrôlées lors d'un contrôle véhicule...). Chaque entrée conserve une
    // clé stable (utilisée dans les enregistrements) et un libellé modifiable à tout moment sans
    // casser les données déjà saisies.
    listesRef: {
      categoriesMateriel: [
        { key: "bacs", label: "Bacs" },
        { key: "chariots", label: "Chariots / diables" },
        { key: "scanners", label: "Scanners" },
        { key: "autre", label: "Autre" }
      ],
      typesVehicule: [
        { key: "camion", label: "Camion" },
        { key: "camionnette", label: "Camionnette" },
        { key: "utilitaire", label: "Utilitaire" },
        { key: "scooter", label: "Scooter" },
        { key: "velo", label: "Vélo" },
        { key: "velo_cargo", label: "Vélo cargo" }
      ],
      partiesControle: [
        { key: "direction", label: "Direction / guidon" },
        { key: "freins", label: "Freins" },
        { key: "roues", label: "Roues et pneus" },
        { key: "transmission", label: "Transmission / chaîne" },
        { key: "eclairage", label: "Éclairage" },
        { key: "structure", label: "Structure / cadre" },
        { key: "moteur", label: "Moteur" },
        { key: "niveaux", label: "Niveaux et fluides" },
        { key: "batterie", label: "Batterie" },
        { key: "securite", label: "Accessoires de sécurité (klaxon, rétroviseurs...)" }
      ],
      // Justificatifs proposés lors de la saisie d'un retard (page Retards), pour chaque client
      // concerné (jusqu'à 3 par client).
      motifsRetard: [
        { key: "trafic", label: "Trafic / circulation" },
        { key: "client_absent", label: "Client absent" },
        { key: "probleme_vehicule", label: "Problème véhicule" },
        { key: "erreur_adresse", label: "Erreur d'adresse" },
        { key: "retard_entrepot", label: "Retard au départ de l'entrepôt" },
        { key: "meteo", label: "Météo" },
        { key: "autre", label: "Autre" }
      ],
      // Temporalité de badgeage : indique, pour chaque client en retard (page Retards), si le
      // livreur a badgé avant, pendant ou après le créneau de commande.
      temporalitesBadge: [
        { key: "avant", label: "Avant le créneau" },
        { key: "pendant", label: "Pendant le créneau" },
        { key: "apres", label: "Après le créneau" }
      ],
      // Types d'absence proposés dans Planning (case du planning et "Nouvelle demande"). Chaque
      // type porte une couleur (hex) personnalisable depuis Annexes, reprise sur la grille du
      // planning et sur le récapitulatif "Effectif du jour". Les types "Travail" et "Repos" ne
      // font pas partie de cette liste : ce sont des jours travaillés/de repos, pas des absences.
      typesAbsence: [
        { key: "cp", label: "Congé payé (CP)", color: "#2f7bd6" },
        { key: "rtt", label: "RTT", color: "#14b8a6" },
        { key: "absence", label: "Absence injustifiée", color: "#d64545" },
        { key: "maladie", label: "Arrêt maladie", color: "#d68a13" },
        { key: "ferie", label: "Jour férié", color: "#3454d1" }
      ]
    },
    // Planning hebdomadaire des livreurs : une entrée par livreur et par jour (travail / repos /
    // congé / absence...), des demandes d'absence (historique) qui alimentent la génération
    // automatique, et des réglages par défaut (horaires, pause, dimanche travaillé ou non).
    planningEntrees: [],
    demandesAbsence: [],
    // Historique des véhicules attribués aux livreurs : { id, vehiculeId, livreurId, debut, fin }
    // (fin vide = attribution en cours).
    attributions: [],
    planningReglages: {
      heureDebut: "08:00",
      heureFin: "17:00",
      dimancheTravaille: false,
      pauseActive: true,
      pauseDuree: 60,
      // Nombre de jours travaillés sur une même semaine (lundi à dimanche) au-delà duquel les
      // jours suivants sont comptés comme heures supplémentaires dans le récapitulatif du livreur.
      joursAvantHeuresSup: 5,
      // Contrôles du planning : nombre maximum de jours travaillés consécutifs, repos minimum entre
      // deux journées (heures) et effectif minimum par entrepôt ({ entrepotId: nombre }).
      maxJoursConsecutifs: 6,
      reposMinHeures: 11,
      effectifMinimum: {},
      // Droits annuels de congés par défaut (jours), modifiables livreur par livreur.
      droitCPDefaut: 30,
      droitRTTDefaut: 0
    }
  };

  var _migratedFlag = false;
  function prepareParsed(parsed) {
    Object.keys(DEFAULT_DATA).forEach(function (k) {
      if (parsed[k] === undefined) parsed[k] = JSON.parse(JSON.stringify(DEFAULT_DATA[k]));
    });
    _migratedFlag = !!migrateData(parsed);
    return parsed;
  }

  function load() {
    var raw;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      console.warn("localStorage inaccessible :", e);
      raw = null;
    }
    if (!raw) return JSON.parse(JSON.stringify(DEFAULT_DATA));
    try {
      var parsed = JSON.parse(raw);
      // s'assure que toutes les collections existent (rétro-compatibilité)
      Object.keys(DEFAULT_DATA).forEach(function (k) {
        if (parsed[k] === undefined) parsed[k] = JSON.parse(JSON.stringify(DEFAULT_DATA[k]));
      });
      if (migrateData(parsed)) {
        // Les anciennes données ont été converties vers le nouveau format : on sauvegarde
        // tout de suite pour ne pas refaire la migration à chaque chargement.
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed)); } catch (e) { /* silencieux */ }
      }
      return parsed;
    } catch (e) {
      console.error("Données corrompues, réinitialisation.", e);
      return JSON.parse(JSON.stringify(DEFAULT_DATA));
    }
  }

  // Crée l'attribution "en cours" des livreurs qui ont un véhicule mais aucune attribution ouverte.
  function ensureAttributionsIn(data) {
    var changed = false;
    if (!Array.isArray(data.attributions)) data.attributions = [];
    data.livreurs.forEach(function (l) {
      if (!l.vehiculeId) return;
      var open = data.attributions.some(function (a) { return a.livreurId === l.id && a.vehiculeId === l.vehiculeId && !a.fin; });
      if (!open) {
        data.attributions.push({ id: uid("att"), vehiculeId: l.vehiculeId, livreurId: l.id, debut: l.dateEmbauche || isoToday(), fin: "" });
        changed = true;
      }
    });
    return changed;
  }
  function isoToday() { return new Date().toISOString().slice(0, 10); }

  // -----------------------------------------------------------------------
  // Migrations de données (évolutions du format au fil des versions)
  // -----------------------------------------------------------------------
  // Retourne true si au moins une donnée a été convertie (utile pour savoir s'il faut
  // ré-enregistrer immédiatement).
  function migrateData(data) {
    var changed = false;

    // 1) Un livreur pouvait auparavant être rattaché à un seul entrepôt (entrepotId).
    //    On passe désormais à une liste d'entrepôts (entrepotIds) pour permettre
    //    le rattachement à plusieurs sites.
    data.livreurs.forEach(function (l) {
      if (!Array.isArray(l.entrepotIds)) {
        l.entrepotIds = l.entrepotId ? [l.entrepotId] : [];
        changed = true;
      }
      if (!Array.isArray(l.tags)) { l.tags = []; changed = true; }
    });

    // 2) Les entrepôts peuvent eux aussi changer de nom (renommage, fusion...) : on leur
    //    ajoute la même notion de tags / anciens noms que pour les livreurs.
    data.entrepots.forEach(function (e) {
      if (!Array.isArray(e.tags)) { e.tags = []; changed = true; }
    });

    // 3) Les paliers de primes étaient basés sur un nombre total de livraisons sur la
    //    période. Ils sont désormais basés sur la moyenne quotidienne de bacs livrés
    //    (total de bacs de la période ÷ nombre de jours travaillés). Le seuil existant
    //    est converti en estimation de départ (à ajuster par l'utilisateur si besoin) :
    //    on part de l'hypothèse d'environ 20 jours travaillés sur la période d'origine
    //    et d'environ 2 bacs par livraison.
    data.primesTiers.forEach(function (t) {
      if (t.seuilBacsJour === undefined && t.seuilLivraisons !== undefined) {
        t.seuilBacsJour = Math.round((Number(t.seuilLivraisons) || 0) / 20 * 2);
        changed = true;
      }
    });

    // 4) Chaque ticket de réparation porte désormais un numéro de référence (ex. TCK-0007),
    //    attribué une fois pour toutes à la création et jamais modifié ensuite. On complète
    //    les tickets existants qui n'en ont pas encore, en respectant l'ordre chronologique
    //    de création, puis on s'assure que le compteur de prochain numéro est bien à jour.
    if (!data.settings) { data.settings = {}; changed = true; }
    if (!data.settings.nextTicketNumber) { data.settings.nextTicketNumber = 1; changed = true; }
    var maxTicketNumber = 0;
    data.ticketsReparation.forEach(function (t) {
      if (typeof t.ticketNumber === "number" && t.ticketNumber > maxTicketNumber) maxTicketNumber = t.ticketNumber;
    });
    var ticketsSansNumero = data.ticketsReparation.filter(function (t) { return typeof t.ticketNumber !== "number"; });
    if (ticketsSansNumero.length) {
      ticketsSansNumero.sort(function (a, b) { return (a.dateCreation || "").localeCompare(b.dateCreation || ""); });
      ticketsSansNumero.forEach(function (t) {
        maxTicketNumber++;
        t.ticketNumber = maxTicketNumber;
      });
      changed = true;
    }
    if (data.settings.nextTicketNumber <= maxTicketNumber) {
      data.settings.nextTicketNumber = maxTicketNumber + 1;
      changed = true;
    }

    // 5) Les tickets pouvaient jusqu'ici uniquement représenter une réparation. On introduit une
    //    "nature" de ticket ("reparation" ou "controle", pour les contrôles préventifs effectués
    //    par le réparateur sans demande préalable) : tout ticket existant est considéré comme une
    //    réparation classique.
    data.ticketsReparation.forEach(function (t) {
      if (!t.nature) { t.nature = "reparation"; changed = true; }
    });

    // 6) Les listes de référence utilisées dans les formulaires (catégories de matériel, types de
    //    véhicules, parties contrôlées lors d'un contrôle...) sont désormais personnalisables depuis
    //    la page Annexes. On les initialise avec les valeurs par défaut historiques si absentes.
    if (!data.listesRef) { data.listesRef = JSON.parse(JSON.stringify(DEFAULT_DATA.listesRef)); changed = true; }

    // 7) Le seuil de jours travaillés avant heures supplémentaires est un ajout récent aux
    //    réglages du planning : on le complète avec sa valeur par défaut s'il est absent (les
    //    utilisateurs ayant déjà des réglages de planning n'ont, eux, que ce champ à compléter).
    if (data.planningReglages && data.planningReglages.joursAvantHeuresSup === undefined) {
      data.planningReglages.joursAvantHeuresSup = DEFAULT_DATA.planningReglages.joursAvantHeuresSup;
      changed = true;
    }

    // 8) La liste de référence des justificatifs de retard (page Annexes) est un ajout récent :
    //    on la complète avec ses valeurs par défaut si un listesRef existant ne l'a pas encore.
    if (data.listesRef && !Array.isArray(data.listesRef.motifsRetard)) {
      data.listesRef.motifsRetard = JSON.parse(JSON.stringify(DEFAULT_DATA.listesRef.motifsRetard));
      changed = true;
    }

    // 8 bis) Liste « Temporalité pour badger » (ajout récent) : complétée avec ses valeurs par défaut.
    if (data.listesRef && !Array.isArray(data.listesRef.temporalitesBadge)) {
      data.listesRef.temporalitesBadge = JSON.parse(JSON.stringify(DEFAULT_DATA.listesRef.temporalitesBadge));
      changed = true;
    }

    // 9) Un retard portait auparavant une simple liste d'identifiants clients (clientIds). Chaque
    //    client concerné a désormais son propre temps de retard et jusqu'à 3 justificatifs : on
    //    convertit vers la nouvelle structure clients: [{clientId, tempsRetard, justifications}].
    (data.retards || []).forEach(function (r) {
      if (!Array.isArray(r.clients)) {
        var ids = Array.isArray(r.clientIds) ? r.clientIds : [];
        r.clients = ids.map(function (id) { return { clientId: id, tempsRetard: null, justifications: [] }; });
        delete r.clientIds;
        changed = true;
      }
    });

    // 10) Les types d'absence (CP, RTT, arrêt maladie, absence injustifiée, jour férié) étaient
    //     auparavant figés dans le code de la page Planning. Ils vivent désormais dans une liste
    //     de référence personnalisable (page Annexes), avec une couleur par type reprise sur la
    //     grille du planning et le récapitulatif "Effectif du jour" : on la complète avec ses
    //     valeurs par défaut si un listesRef existant ne l'a pas encore.
    if (data.listesRef && !Array.isArray(data.listesRef.typesAbsence)) {
      data.listesRef.typesAbsence = JSON.parse(JSON.stringify(DEFAULT_DATA.listesRef.typesAbsence));
      changed = true;
    }

    // 9) Historique des attributions de véhicules : on crée l'attribution en cours de chaque
    //    livreur qui a déjà un véhicule assigné (début = date d'embauche, à défaut aujourd'hui).
    if (!Array.isArray(data.attributions)) { data.attributions = []; changed = true; }
    if (ensureAttributionsIn(data)) changed = true;

    return changed;
  }

  var _cache = null;

  function getData() {
    if (!_cache) _cache = load();
    return _cache;
  }

  // Abonnés notifiés après chaque sauvegarde réussie (ex : sauvegarde automatique dans un
  // fichier JSON lié, voir outils.js). Ils ne doivent jamais rappeler save().
  var saveListeners = [];
  function onSave(fn) { saveListeners.push(fn); }

  // -----------------------------------------------------------------------
  // Persistance : IndexedDB (plusieurs centaines de Mo) avec repli sur localStorage (≈ 5 Mo)
  //
  // localStorage plafonne à environ 5 Mo par site : une fois le planning, le journal des
  // livraisons et l'historique volumineux, l'enregistrement échouait (« espace de stockage local
  // insuffisant »). Les données sont donc conservées en mémoire (_cache, accès synchrone comme
  // avant) et écrites dans IndexedDB en arrière-plan, par lots (quelques dizaines de ms après la
  // dernière modification) et immédiatement quand la page se ferme ou passe en arrière-plan.
  // Au premier lancement, les données existantes de localStorage sont migrées automatiquement.
  // Si IndexedDB est indisponible (navigation privée, navigateur ancien…), l'ancien mode
  // localStorage reste utilisé.
  // -----------------------------------------------------------------------
  var IDB_NAME = "livraisonmanager";
  var IDB_STORE = "kv";
  var _idb = null;
  var _dirty = false, _writing = false, _flushTimer = null;
  var _initDone = false;
  var saveErrorListeners = [];
  function onSaveError(fn) { saveErrorListeners.push(fn); }
  function notifySaveError(e) { console.error("Écriture IndexedDB impossible :", e); saveErrorListeners.forEach(function (fn) { try { fn(e); } catch (e2) { console.error(e2); } }); }

  function idbOpen(cb) {
    var done = false;
    function end(err, db) { if (done) return; done = true; cb(err, db); }
    try {
      if (typeof indexedDB === "undefined" || !indexedDB) { end(new Error("IndexedDB indisponible")); return; }
      var req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function () { try { req.result.createObjectStore(IDB_STORE); } catch (e) { /* existe déjà */ } };
      req.onsuccess = function () { end(null, req.result); };
      req.onerror = function () { end(req.error || new Error("Ouverture IndexedDB impossible")); };
      req.onblocked = function () { end(new Error("IndexedDB bloquée")); };
      setTimeout(function () { end(new Error("IndexedDB : délai dépassé")); }, 4000);
    } catch (e) { end(e); }
  }
  function idbGet(db, cb) {
    try {
      var tx = db.transaction(IDB_STORE, "readonly");
      var rq = tx.objectStore(IDB_STORE).get(STORAGE_KEY);
      rq.onsuccess = function () { cb(null, rq.result); };
      rq.onerror = function () { cb(rq.error || new Error("Lecture IndexedDB impossible")); };
    } catch (e) { cb(e); }
  }
  function idbPut(db, value, cb) {
    try {
      var tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(value, STORAGE_KEY);
      tx.oncomplete = function () { cb(null); };
      tx.onerror = function () { cb(tx.error || new Error("Écriture IndexedDB impossible")); };
      tx.onabort = function () { cb(tx.error || new Error("Écriture IndexedDB annulée")); };
    } catch (e) { cb(e); }
  }

  // Charge les données (IndexedDB, avec migration depuis localStorage) AVANT le premier affichage.
  function init(cb) {
    if (_initDone) { cb(); return; }
    function finish() {
      _initDone = true;
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* facultatif */ }
      global.addEventListener("pagehide", flushNow);
      global.addEventListener("beforeunload", flushNow);
      document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") flushNow(); });
      cb();
    }
    idbOpen(function (err, db) {
      if (err || !db) { console.warn("IndexedDB indisponible, repli sur localStorage :", err); finish(); return; }
      idbGet(db, function (err2, val) {
        if (err2) { console.warn("Lecture IndexedDB impossible, repli sur localStorage :", err2); finish(); return; }
        if (val && typeof val === "object") {
          _cache = prepareParsed(val);
          _idb = db;
          if (_migratedFlag) { _dirty = true; scheduleFlush(); }
          finish();
          return;
        }
        // Base IndexedDB vide : migration éventuelle des données localStorage existantes.
        var raw = null;
        try { raw = localStorage.getItem(STORAGE_KEY); } catch (e) { raw = null; }
        if (!raw) { _idb = db; finish(); return; }
        var parsed;
        try { parsed = prepareParsed(JSON.parse(raw)); } catch (e) { console.error("Données localStorage illisibles, migration abandonnée.", e); _idb = db; finish(); return; }
        idbPut(db, parsed, function (err3) {
          if (err3) { console.warn("Migration vers IndexedDB impossible, repli sur localStorage :", err3); finish(); return; }
          _cache = parsed;
          _idb = db;
          // Copie vérifiée : on libère l'espace localStorage.
          try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* silencieux */ }
          finish();
        });
      });
    });
  }

  function scheduleFlush() {
    if (_flushTimer) return;
    _flushTimer = setTimeout(function () { _flushTimer = null; flushNow(); }, 60);
  }

  function flushNow() {
    if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
    if (!_idb || !_dirty) return;
    if (_writing) return; // l'écriture en cours relancera un vidage à sa fin
    _dirty = false;
    _writing = true;
    idbPut(_idb, _cache, function (err) {
      _writing = false;
      if (err) { _dirty = true; notifySaveError(err); return; }
      if (_dirty) scheduleFlush();
    });
  }

  function notifySaved() { saveListeners.forEach(function (fn) { try { fn(); } catch (e2) { console.error(e2); } }); }

  function save() {
    if (_idb) {
      _dirty = true;
      scheduleFlush();
      notifySaved();
      return true;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(_cache));
    } catch (e) {
      console.error("Impossible de sauvegarder :", e);
      return false;
    }
    notifySaved();
    return true;
  }

  // -----------------------------------------------------------------------
  // CRUD générique
  // -----------------------------------------------------------------------

  function list(collection) {
    return getData()[collection] || [];
  }

  function get(collection, id) {
    return list(collection).find(function (x) { return x.id === id; }) || null;
  }

  function add(collection, obj) {
    var data = getData();
    if (!obj.id) obj.id = uid(collection.slice(0, 3));
    obj.createdAt = obj.createdAt || new Date().toISOString();
    data[collection].push(obj);
    save();
    return obj;
  }

  // -----------------------------------------------------------------------
  // Journal d'activité (page Historique)
  // -----------------------------------------------------------------------
  var HISTORIQUE_MAX = 3000; // évite une croissance illimitée du stockage local sur le long terme

  // Enregistre une ligne dans le journal d'activité. `page` est le nom de la section concernée
  // (ex : "Livreurs"), `action` l'un de "ajout" / "modification" / "suppression", `description`
  // un résumé prêt à afficher (ex : "Ajout livreur : Jean Dupont"). Best-effort : une erreur de
  // sauvegarde (quota dépassé) n'interrompt jamais l'opération métier qui vient de réussir.
  function logHistorique(page, action, description) {
    try {
      var data = getData();
      if (!Array.isArray(data.historique)) data.historique = [];
      data.historique.push({
        id: uid("hist"),
        ts: new Date().toISOString(),
        page: page,
        action: action,
        description: description
      });
      if (data.historique.length > HISTORIQUE_MAX) {
        data.historique = data.historique.slice(data.historique.length - HISTORIQUE_MAX);
      }
      save();
    } catch (e) {
      console.warn("Journal d'activité : entrée non enregistrée.", e);
    }
  }

  // Compare deux versions d'un enregistrement sur une liste de champs donnée et renvoie un
  // résumé lisible des champs qui ont changé (ex : "Téléphone : 0102030405, Ville : Lyon"), pour
  // construire une description de modification dans le journal d'activité. `fields` est un objet
  // { nomDeChamp: "Libellé affiché" }. Les valeurs vides/égales sont ignorées ; renvoie "" si
  // rien de notable n'a changé (ex : seule une case à cocher technique a bougé).
  function summarizeFieldChanges(before, after, fields) {
    var parts = [];
    Object.keys(fields).forEach(function (key) {
      var oldVal = before ? before[key] : undefined;
      var newVal = after ? after[key] : undefined;
      var oldStr = (oldVal === undefined || oldVal === null) ? "" : String(oldVal).trim();
      var newStr = (newVal === undefined || newVal === null) ? "" : String(newVal).trim();
      if (oldStr === newStr) return;
      if (!newStr) return; // champ vidé : pas assez parlant pour figurer dans le résumé
      parts.push(fields[key] + " : " + newStr);
    });
    return parts.join(", ");
  }

  // Attribue et consomme le prochain numéro de référence de ticket de réparation
  // (compteur global persistant, jamais réutilisé même après suppression d'un ticket).
  function nextTicketNumber() {
    var data = getData();
    if (!data.settings) data.settings = {};
    if (!data.settings.nextTicketNumber) data.settings.nextTicketNumber = 1;
    var n = data.settings.nextTicketNumber;
    data.settings.nextTicketNumber = n + 1;
    save();
    return n;
  }

  // Insère un lot d'objets en une seule sauvegarde (beaucoup plus rapide qu'un add() par ligne
  // lors d'un import de plusieurs centaines/milliers de lignes).
  function bulkAdd(collection, objects) {
    var data = getData();
    var now = new Date().toISOString();
    objects.forEach(function (obj) {
      if (!obj.id) obj.id = uid(collection.slice(0, 3));
      obj.createdAt = obj.createdAt || now;
      data[collection].push(obj);
    });
    save();
    return objects;
  }

  function update(collection, id, patch) {
    var data = getData();
    var idx = data[collection].findIndex(function (x) { return x.id === id; });
    if (idx === -1) return null;
    data[collection][idx] = Object.assign({}, data[collection][idx], patch, { updatedAt: new Date().toISOString() });
    save();
    return data[collection][idx];
  }

  function remove(collection, id) {
    var data = getData();
    var before = data[collection].length;
    data[collection] = data[collection].filter(function (x) { return x.id !== id; });
    save();
    return data[collection].length < before;
  }

  // Supprime plusieurs enregistrements en une seule sauvegarde (beaucoup plus rapide qu'un
  // remove() par ligne lors d'une suppression groupée portant sur de nombreuses entrées).
  function bulkRemove(collection, ids) {
    var data = getData();
    var idSet = {};
    ids.forEach(function (id) { idSet[id] = true; });
    var before = data[collection].length;
    data[collection] = data[collection].filter(function (x) { return !idSet[x.id]; });
    var removed = before - data[collection].length;
    if (removed) save();
    return removed;
  }

  // -----------------------------------------------------------------------
  // Listes de référence personnalisables (page Annexes) : catégories de matériel, types de
  // véhicules, parties contrôlées lors d'un contrôle véhicule, etc. Chaque liste est un tableau
  // de { key, label } où la clé est stable (référencée par les enregistrements) et le libellé
  // librement modifiable.
  // -----------------------------------------------------------------------
  function listeItems(name) {
    var data = getData();
    if (!data.listesRef || !Array.isArray(data.listesRef[name])) return [];
    return data.listesRef[name];
  }

  function listeLabel(name, key) {
    var item = listeItems(name).find(function (i) { return i.key === key; });
    return item ? item.label : null;
  }

  function addListeItem(name, label, extra) {
    var data = getData();
    if (!data.listesRef) data.listesRef = {};
    if (!Array.isArray(data.listesRef[name])) data.listesRef[name] = [];
    var item = { key: uid("li"), label: label };
    if (extra) Object.keys(extra).forEach(function (k) { item[k] = extra[k]; });
    data.listesRef[name].push(item);
    save();
    return item;
  }

  function updateListeItem(name, key, label) {
    var item = listeItems(name).find(function (i) { return i.key === key; });
    if (item) { item.label = label; save(); }
    return item;
  }

  // Met à jour la couleur (hex) d'une entrée de liste — utilisée pour typesAbsence (page
  // Annexes), reprise sur la grille du planning et le récapitulatif "Effectif du jour".
  function setListeItemColor(name, key, color) {
    var item = listeItems(name).find(function (i) { return i.key === key; });
    if (item) { item.color = color; save(); }
    return item;
  }

  function removeListeItem(name, key) {
    var data = getData();
    if (!data.listesRef || !Array.isArray(data.listesRef[name])) return false;
    var before = data.listesRef[name].length;
    data.listesRef[name] = data.listesRef[name].filter(function (i) { return i.key !== key; });
    save();
    return data.listesRef[name].length < before;
  }

  // -----------------------------------------------------------------------
  // Planning des livreurs : réglages par défaut + accès rapide à l'entrée d'un livreur pour
  // un jour donné (create-or-update en une seule fonction, utilisée aussi bien par l'édition
  // manuelle d'une case que par la génération automatique en masse).
  // -----------------------------------------------------------------------
  function getPlanningReglages() {
    var data = getData();
    if (!data.planningReglages) data.planningReglages = JSON.parse(JSON.stringify(DEFAULT_DATA.planningReglages));
    var pr = data.planningReglages;
    if (pr.maxJoursConsecutifs === undefined) pr.maxJoursConsecutifs = DEFAULT_DATA.planningReglages.maxJoursConsecutifs;
    if (pr.reposMinHeures === undefined) pr.reposMinHeures = DEFAULT_DATA.planningReglages.reposMinHeures;
    if (!pr.effectifMinimum) pr.effectifMinimum = {};
    if (pr.droitCPDefaut === undefined) pr.droitCPDefaut = DEFAULT_DATA.planningReglages.droitCPDefaut;
    if (pr.droitRTTDefaut === undefined) pr.droitRTTDefaut = DEFAULT_DATA.planningReglages.droitRTTDefaut;
    return pr;
  }

  function isoAddDays(iso, n) {
    var d = new Date(iso + "T12:00:00");
    d.setDate(d.getDate() + n);
    return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
  }

  // Entrepôts en sous-effectif un jour donné : nombre de livreurs « Travail » rattachés à
  // l'entrepôt inférieur à l'effectif minimum défini dans les réglages du planning. Un jour sans
  // aucune entrée de planning (non planifié) ou un dimanche non travaillé n'est pas contrôlé.
  function planningSousEffectif(dateIso) {
    var r = getPlanningReglages(), mins = r.effectifMinimum || {}, out = [];
    var dow = new Date(dateIso + "T12:00:00").getDay();
    if (dow === 0 && !r.dimancheTravaille) return out;
    var entrees = list("planningEntrees").filter(function (e) { return e.date === dateIso; });
    if (!entrees.length) return out;
    var travail = {};
    entrees.forEach(function (e) { if (e.type === "travail") travail[e.livreurId] = true; });
    var livreurs = list("livreurs");
    list("entrepots").forEach(function (ent) {
      var min = Number(mins[ent.id]) || 0;
      if (!min) return;
      var present = livreurs.filter(function (l) { return travail[l.id] && livreurAEntrepot(l, ent.id); }).length;
      if (present < min) out.push({ entrepotId: ent.id, nom: ent.nom, present: present, min: min });
    });
    return out;
  }

  function hhmmToHours(t) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(t || "");
    return m ? Number(m[1]) + Number(m[2]) / 60 : null;
  }

  // Contrôles de repos sur une période : jours travaillés consécutifs au-delà du maximum et
  // repos quotidien insuffisant entre deux journées. Un historique de 7 jours avant le début est
  // pris en compte pour ne pas "perdre" une série commencée la semaine précédente.
  function planningAlertes(startIso, endIso) {
    var r = getPlanningReglages();
    var max = Number(r.maxJoursConsecutifs) || 0, minRest = Number(r.reposMinHeures) || 0;
    var idx = {};
    list("planningEntrees").forEach(function (e) { idx[e.livreurId + "|" + e.date] = e; });
    var consec = [], repos = [];
    list("livreurs").forEach(function (l) {
      if (l.statut === "inactif") return;
      var run = 0, runStart = null, prev = null;
      for (var d = isoAddDays(startIso, -7); d <= endIso; d = isoAddDays(d, 1)) {
        var e = idx[l.id + "|" + d];
        var isWork = !!(e && e.type === "travail");
        if (isWork) {
          if (!run) runStart = d;
          run++;
          if (max && run > max && d >= startIso) consec.push({ livreurId: l.id, date: d, run: run, debut: runStart });
          if (minRest && prev && prev.type === "travail" && d >= startIso) {
            var fin = hhmmToHours(prev.heureFin), deb = hhmmToHours(e.heureDebut), ddeb = hhmmToHours(prev.heureDebut);
            if (fin !== null && deb !== null && (ddeb === null || fin > ddeb)) {
              var h = (24 - fin) + deb;
              if (h < minRest) repos.push({ livreurId: l.id, date: d, heures: Math.round(h * 10) / 10 });
            }
          }
        } else { run = 0; }
        prev = e || null;
      }
    });
    return { consecutifs: consec, reposInsuffisant: repos };
  }

  function savePlanningReglages(patch) {
    var r = getPlanningReglages();
    Object.keys(patch).forEach(function (k) { r[k] = patch[k]; });
    save();
    return r;
  }

  function planningEntreeFor(livreurId, dateIso) {
    return list("planningEntrees").find(function (e) { return e.livreurId === livreurId && e.date === dateIso; }) || null;
  }

  function upsertPlanningEntree(livreurId, dateIso, patch) {
    var data = getData();
    var existing = data.planningEntrees.find(function (e) { return e.livreurId === livreurId && e.date === dateIso; });
    if (existing) {
      Object.keys(patch).forEach(function (k) { existing[k] = patch[k]; });
      save();
      return existing;
    }
    var obj = Object.assign({ id: uid("pln"), livreurId: livreurId, date: dateIso, createdAt: new Date().toISOString() }, patch);
    data.planningEntrees.push(obj);
    save();
    return obj;
  }

  // Variante en masse d'upsertPlanningEntree : une seule sauvegarde localStorage pour tout le
  // lot au lieu d'une par case. Indispensable pour la génération automatique du planning (bouton
  // "Proposer planning"), qui peut créer/mettre à jour plusieurs centaines de cases d'un coup —
  // appeler upsertPlanningEntree (donc save()) à chaque case y provoquait un gel du navigateur
  // ("la page ne répond pas"), chaque save() ré-écrivant l'intégralité des données de l'application.
  //
  // La recherche de la case existante utilise un index (objet livreurId|date -> position dans le
  // tableau) construit une seule fois, plutôt qu'un .find() (recherche linéaire) répété pour
  // chaque élément du lot : avec un tableau planningEntrees qui grossit mois après mois, une
  // recherche linéaire par case (donc en O(nombre de cases à écrire × nombre de cases déjà
  // enregistrées)) suffisait à elle seule à geler le navigateur sur une génération portant sur
  // plusieurs mois/plusieurs livreurs, même une fois la sauvegarde elle-même regroupée en un seul
  // appel.
  // Retourne { count, saved } plutôt qu'un simple nombre : `saved` vaut false si
  // localStorage.setItem a échoué (ex : quota de stockage dépassé). Sans cela, un échec de
  // sauvegarde passait inaperçu — l'écran affichait bien les nouvelles cases (elles restent en
  // mémoire) et un message de succès s'affichait, mais rien n'était réellement persisté : au
  // rechargement suivant, tout le travail de génération avait disparu, ce qui pouvait donner
  // l'impression que "la génération ne fonctionne pas".
  function bulkUpsertPlanningEntree(entries) {
    var data = getData();
    var now = new Date().toISOString();
    var index = {};
    data.planningEntrees.forEach(function (e, i) { index[e.livreurId + "|" + e.date] = i; });
    entries.forEach(function (item) {
      var key = item.livreurId + "|" + item.date;
      var idx = index[key];
      if (idx !== undefined) {
        var existing = data.planningEntrees[idx];
        Object.keys(item.patch).forEach(function (k) { existing[k] = item.patch[k]; });
      } else {
        var obj = Object.assign({ id: uid("pln"), livreurId: item.livreurId, date: item.date, createdAt: now }, item.patch);
        data.planningEntrees.push(obj);
        index[key] = data.planningEntrees.length - 1;
      }
    });
    var saved = true;
    if (entries.length) saved = save();
    return { count: entries.length, saved: saved };
  }

  function removePlanningEntree(livreurId, dateIso) {
    var data = getData();
    var before = data.planningEntrees.length;
    data.planningEntrees = data.planningEntrees.filter(function (e) { return !(e.livreurId === livreurId && e.date === dateIso); });
    var removed = data.planningEntrees.length < before;
    if (removed) save();
    return removed;
  }

  // Une date (iso "YYYY-MM-DD") est-elle couverte par une demande d'absence de ce livreur ?
  // Retourne la demande correspondante (la plus récente si plusieurs se chevauchent) ou null.
  function demandeAbsencePour(livreurId, dateIso) {
    var matches = list("demandesAbsence").filter(function (d) {
      return d.livreurId === livreurId && Array.isArray(d.jours) && d.jours.indexOf(dateIso) !== -1;
    });
    if (!matches.length) return null;
    matches.sort(function (a, b) { return (b.dateDemande || "").localeCompare(a.dateDemande || ""); });
    return matches[0];
  }

  // -----------------------------------------------------------------------
  // Retards : au plus un enregistrement de retard par entrée du journal des livraisons
  // (livraisonId), sur le même principe que planningEntreeFor/upsertPlanningEntree.
  // -----------------------------------------------------------------------
  function retardPourLivraison(livraisonId) {
    return list("retards").find(function (r) { return r.livraisonId === livraisonId; }) || null;
  }

  function upsertRetard(livraisonId, patch) {
    var data = getData();
    var existing = data.retards.find(function (r) { return r.livraisonId === livraisonId; });
    if (existing) {
      Object.keys(patch).forEach(function (k) { existing[k] = patch[k]; });
      existing.updatedAt = new Date().toISOString();
      save();
      return existing;
    }
    var obj = Object.assign({ id: uid("ret"), livraisonId: livraisonId, createdAt: new Date().toISOString() }, patch);
    data.retards.push(obj);
    save();
    return obj;
  }

  function removeRetard(livraisonId) {
    var data = getData();
    var before = data.retards.length;
    data.retards = data.retards.filter(function (r) { return r.livraisonId !== livraisonId; });
    var removed = data.retards.length < before;
    if (removed) save();
    return removed;
  }

  // Liste plate des identifiants clients concernés par un retard (chaque client porte son propre
  // temps de retard et jusqu'à 3 justificatifs dans r.clients : [{clientId, tempsRetard, justifications}]).
  function retardClientIds(r) {
    return Array.isArray(r && r.clients) ? r.clients.map(function (c) { return c.clientId; }) : [];
  }

  // -----------------------------------------------------------------------
  // Helpers domaine
  // -----------------------------------------------------------------------

  function entrepotNom(id) {
    var e = get("entrepots", id);
    return e ? e.nom : null;
  }

  function livreurNomComplet(l) {
    if (!l) return "";
    return ((l.prenom || "") + " " + (l.nom || "")).trim();
  }

  function livreurNom(id) {
    var l = get("livreurs", id);
    return l ? livreurNomComplet(l) : null;
  }

  function resolveEntrepotByName(nom) {
    var target = normalizeStr(nom);
    if (!target) return null;
    return list("entrepots").find(function (e) {
      if (normalizeStr(e.nom) === target) return true;
      if (Array.isArray(e.tags) && e.tags.some(function (t) { return normalizeStr(t) === target; })) return true;
      return false;
    }) || null;
  }

  // Indique si un livreur est rattaché à un entrepôt donné (un livreur peut désormais
  // être rattaché à plusieurs entrepôts).
  function livreurAEntrepot(l, entrepotId) {
    return !!l && Array.isArray(l.entrepotIds) && l.entrepotIds.indexOf(entrepotId) !== -1;
  }

  // Soldes de congés (année civile) : droit annuel (par livreur, sinon valeur par défaut des
  // réglages du planning ; proratisé l'année d'embauche) moins les jours « CP » / « RTT » posés
  // dans le planning. Un droit à 0 signifie « pas de suivi » pour ce type.
  function droitConges(l, type, year) {
    var r = getPlanningReglages();
    var key = type === "cp" ? "droitCP" : "droitRTT";
    var def = type === "cp" ? r.droitCPDefaut : r.droitRTTDefaut;
    var raw = l ? l[key] : undefined;
    var v = (raw !== undefined && raw !== null && raw !== "") ? Number(raw) : Number(def);
    if (!isFinite(v) || v <= 0) return 0;
    var he = l && l.dateEmbauche ? l.dateEmbauche : "";
    if (he && he.slice(0, 4) > String(year)) return 0;
    if (he && he.slice(0, 4) === String(year)) {
      var total = daysBetweenIso(year + "-01-01", year + "-12-31") + 1;
      var left = daysBetweenIso(he, year + "-12-31") + 1;
      v = Math.round(v * left / total * 2) / 2;
    }
    return v;
  }

  function soldeConges(l, year) {
    year = year || new Date().getFullYear();
    var from = year + "-01-01", to = year + "-12-31", today = todayISO();
    var res = { year: year, cp: { droit: droitConges(l, "cp", year), pris: 0, avenir: 0 }, rtt: { droit: droitConges(l, "rtt", year), pris: 0, avenir: 0 } };
    list("planningEntrees").forEach(function (e) {
      if (e.livreurId !== l.id || e.date < from || e.date > to) return;
      if (e.type === "cp" || e.type === "rtt") { res[e.type].pris++; if (e.date > today) res[e.type].avenir++; }
    });
    ["cp", "rtt"].forEach(function (t) {
      res[t].restant = res[t].droit - res[t].pris;
      res[t].suivi = res[t].droit > 0;
      res[t].depasse = res[t].droit > 0 && res[t].restant < 0;
    });
    return res;
  }

  // Livreurs actifs ayant posé plus de CP / RTT que leur droit.
  function congesDepasses(year) {
    var out = [];
    list("livreurs").forEach(function (l) {
      if (l.statut === "inactif") return;
      var sc = soldeConges(l, year);
      ["cp", "rtt"].forEach(function (t) {
        if (sc[t].depasse) out.push({ livreur: l, type: t, droit: sc[t].droit, pris: sc[t].pris, exces: -sc[t].restant });
      });
    });
    return out;
  }

  // Écart en jours entre deux dates iso (b - a).
  function daysBetweenIso(a, b) {
    return Math.round((new Date(b + "T00:00:00") - new Date(a + "T00:00:00")) / 86400000);
  }

  // Échéances administratives d'un livreur (permis, visite médicale, fin de contrat) échues ou
  // arrivant dans l'horizon (jours). Les livreurs inactifs sont ignorés.
  var ECHEANCES_LIVREUR = [
    { key: "permisExpiration", label: "Permis" },
    { key: "visiteMedicale", label: "Visite médicale" },
    { key: "finContrat", label: "Fin de contrat" }
  ];
  function livreurEcheances(l, horizon) {
    var out = [];
    if (!l || l.statut === "inactif") return out;
    if (horizon === undefined) horizon = 30;
    var today = todayISO();
    ECHEANCES_LIVREUR.forEach(function (def) {
      var d = l[def.key];
      if (!d) return;
      var j = daysBetweenIso(today, d);
      if (j <= horizon) out.push({ key: def.key, label: def.label, date: d, jours: j, etat: j < 0 ? "expire" : "proche" });
    });
    return out.sort(function (a, b) { return a.jours - b.jours; });
  }
  function toutesEcheancesLivreurs(horizon) {
    var out = [];
    list("livreurs").forEach(function (l) {
      livreurEcheances(l, horizon).forEach(function (e) { out.push(Object.assign({ livreur: l }, e)); });
    });
    return out.sort(function (a, b) { return a.jours - b.jours; });
  }

  // Rappel d'entretien au kilométrage : intervalle (km) entre deux entretiens et km relevés au
  // dernier entretien. Retourne null si aucun intervalle n'est défini.
  function vehiculeEntretienKm(v) {
    var inter = Number(v && v.intervalleEntretienKm) || 0;
    if (!inter) return null;
    var base = Number(v.dernierEntretienKm) || 0;
    var restant = base + inter - (Number(v.km) || 0);
    var seuil = Math.max(500, Math.round(inter * 0.1));
    return { restant: restant, etat: restant < 0 ? "depasse" : (restant <= seuil ? "proche" : "ok"), prochainKm: base + inter };
  }

  // Historique des attributions de véhicules : à appeler quand le véhicule d'un livreur change.
  function syncAttribution(livreurId, oldVehId, newVehId) {
    oldVehId = oldVehId || null; newVehId = newVehId || null;
    if (oldVehId === newVehId) return;
    var data = getData(), today = todayISO();
    if (!Array.isArray(data.attributions)) data.attributions = [];
    data.attributions.forEach(function (a) {
      if (a.livreurId === livreurId && !a.fin && (!oldVehId || a.vehiculeId === oldVehId)) a.fin = today;
    });
    if (newVehId) data.attributions.push({ id: uid("att"), vehiculeId: newVehId, livreurId: livreurId, debut: today, fin: "" });
    save();
  }
  function attributionsVehicule(vehId) {
    return list("attributions").filter(function (a) { return a.vehiculeId === vehId; })
      .sort(function (a, b) { return (b.debut || "").localeCompare(a.debut || ""); });
  }
  function attributionsLivreur(livId) {
    return list("attributions").filter(function (a) { return a.livreurId === livId; })
      .sort(function (a, b) { return (b.debut || "").localeCompare(a.debut || ""); });
  }

  // Un livreur est-il déjà embauché à la date donnée (iso "YYYY-MM-DD") ? Sans date d'embauche
  // renseignée, on considère qu'il l'a toujours été. Utilisé par le Planning (un livreur ne
  // s'affiche pas avant son embauche) et par le contrôle des imports de la page Analyse.
  function livreurEmbaucheLe(l, dateIso) {
    return !!l && (!l.dateEmbauche || dateIso >= l.dateEmbauche);
  }

  // Alertes du contrôle des imports (page Analyse) que l'utilisateur a choisi d'ignorer : table
  // clé -> true conservée dans les réglages, pour que l'alerte ne revienne pas à chaque rendu.
  function getControleIgnores() {
    var data = getData();
    if (!data.settings) data.settings = {};
    if (!data.settings.controleIgnores) data.settings.controleIgnores = {};
    return data.settings.controleIgnores;
  }

  function setControleIgnore(key, flag) {
    var ign = getControleIgnores();
    if (flag) ign[key] = true; else delete ign[key];
    return save();
  }

  function clearControleIgnores() {
    getData().settings.controleIgnores = {};
    return save();
  }

  function resolveLivreurByName(nom) {
    var target = normalizeStr(nom);
    if (!target) return null;
    return list("livreurs").find(function (l) {
      if (normalizeStr(livreurNomComplet(l)) === target) return true;
      if (normalizeStr(l.nom) === target) return true;
      if (Array.isArray(l.tags) && l.tags.some(function (t) { return normalizeStr(t) === target; })) return true;
      return false;
    }) || null;
  }

  function clientNom(id) {
    var c = get("clients", id);
    return c ? c.nom : null;
  }

  // Retrouve un client existant par son nom (comparaison insensible à la casse/aux accents),
  // utilisé lors de la saisie des retards pour proposer la création d'un nouveau client
  // uniquement lorsque le nom tapé ne correspond réellement à aucun client déjà enregistré.
  function resolveClientByName(nom) {
    var target = normalizeStr(nom);
    if (!target) return null;
    return list("clients").find(function (c) { return normalizeStr(c.nom) === target; }) || null;
  }

  // Rattache rétroactivement les livraisons déjà importées (mais non reconnues, livreurId vide)
  // dont le nom brut correspond au nom du livreur ou à l'un de ses tags/anciens noms.
  // Ne touche jamais une livraison déjà rattachée à un autre livreur.
  function reattachOrphanLivraisons(livreurId) {
    var l = get("livreurs", livreurId);
    if (!l) return 0;
    var names = [normalizeStr(livreurNomComplet(l)), normalizeStr(l.nom)];
    if (Array.isArray(l.tags)) l.tags.forEach(function (t) { names.push(normalizeStr(t)); });
    names = names.filter(Boolean);
    if (!names.length) return 0;

    var data = getData();
    var count = 0;
    data.livraisons.forEach(function (r) {
      if (!r.livreurId && r.livreurNom && names.indexOf(normalizeStr(r.livreurNom)) !== -1) {
        r.livreurId = livreurId;
        count++;
      }
    });
    if (count) save();
    return count;
  }

  // Rattache rétroactivement les livraisons déjà importées (mais non reconnues, entrepotId vide)
  // dont le nom brut d'entrepôt correspond au nom de l'entrepôt ou à l'un de ses tags/anciens noms.
  // Ne touche jamais une livraison déjà rattachée à un autre entrepôt.
  function reattachOrphanLivraisonsEntrepot(entrepotId) {
    var e = get("entrepots", entrepotId);
    if (!e) return 0;
    var names = [normalizeStr(e.nom)];
    if (Array.isArray(e.tags)) e.tags.forEach(function (t) { names.push(normalizeStr(t)); });
    names = names.filter(Boolean);
    if (!names.length) return 0;

    var data = getData();
    var count = 0;
    data.livraisons.forEach(function (r) {
      if (!r.entrepotId && r.entrepotNom && names.indexOf(normalizeStr(r.entrepotNom)) !== -1) {
        r.entrepotId = entrepotId;
        count++;
      }
    });
    if (count) save();
    return count;
  }

  // Valeur spéciale utilisable comme entrepotId pour un véhicule / matériel qui n'est pas
  // rattaché à un site précis mais à l'ensemble des entrepôts (ex : matériel mutualisé).
  var ENTREPOT_TOUS = "__TOUS__";

  function vehiculesDisponibles(entrepotId) {
    return list("vehicules").filter(function (v) { return !entrepotId || v.entrepotId === entrepotId || v.entrepotId === ENTREPOT_TOUS; });
  }

  // -----------------------------------------------------------------------
  // Primes (calcul partagé par la page Primes, la page Performance livreurs et
  // la fiche détaillée d'une entrée du journal)
  // -----------------------------------------------------------------------

  // Calcule, pour un livreur et une période donnés, la prime issue du barème ainsi que quelques
  // statistiques d'activité. Le barème est appliqué JOUR PAR JOUR (et non sur une moyenne globale) :
  // pour chaque jour travaillé, le total de bacs livrés ce jour-là détermine le palier le plus élevé
  // atteint, dont le montant est ajouté à la prime. Les ajustements manuels (primesAjustements) pris
  // en compte sont ceux dont la période est ENTIÈREMENT CONTENUE dans [start, end] (periodeDebut >=
  // start ET periodeFin <= end) : un ajustement ponctuel sur une seule journée compte donc dans toute
  // vue englobant ce jour, tandis qu'un ajustement sur un mois entier ne compte que si la période
  // affichée couvre ce mois en entier — évite les comptages partiels/ambigus.
  function computePrimePeriode(livreurId, start, end) {
    var tiers = list("primesTiers").slice().sort(function (a, b) { return a.seuilBacsJour - b.seuilBacsJour; });
    var rows = list("livraisons").filter(function (r) { return r.livreurId === livreurId && r.date >= start && r.date <= end; });
    var jours = {};
    rows.forEach(function (r) { jours[r.date] = (jours[r.date] || 0) + (Number(r.nbBacs) || 0); });
    var dates = Object.keys(jours);
    var totalBacs = dates.reduce(function (a, d) { return a + jours[d]; }, 0);
    var nbJours = dates.length;
    var moyenneJour = nbJours ? totalBacs / nbJours : 0;

    var bareme = 0;
    var tierCounts = {}; // libellé de palier -> nombre de jours où ce palier a été atteint
    dates.forEach(function (d) {
      var bacsJour = jours[d];
      var tierReached = null;
      tiers.forEach(function (t) { if (bacsJour >= t.seuilBacsJour) tierReached = t; });
      if (tierReached) {
        bareme += tierReached.montant;
        tierCounts[tierReached.label] = (tierCounts[tierReached.label] || 0) + 1;
      }
    });
    var tierLabel = tiers.filter(function (t) { return tierCounts[t.label]; })
      .map(function (t) { return t.label + " (" + tierCounts[t.label] + "j)"; })
      .join(", ") || "Aucun";

    var ajustement = list("primesAjustements")
      .filter(function (a) { return a.livreurId === livreurId && a.periodeDebut >= start && a.periodeFin <= end; })
      .reduce(function (s, a) { return s + (Number(a.montant) || 0); }, 0);

    return {
      nbJours: nbJours, bacs: totalBacs, moyenneJour: moyenneJour,
      tierLabel: tierLabel, tierCounts: tierCounts,
      bareme: bareme, ajustement: ajustement, total: bareme + ajustement
    };
  }

  // -----------------------------------------------------------------------
  // Tickets de réparation (véhicules + autre matériel)
  // -----------------------------------------------------------------------

  // Libellé d'affichage d'un véhicule ou d'un matériel (utilisé par les tickets, y compris
  // quand l'élément d'origine a depuis été supprimé — d'où le fallback sur ticket.materielLabel).
  function materielLabel(type, id) {
    if (type === "vehicule") {
      var v = get("vehicules", id);
      return v ? (v.plaque + (v.type ? " (" + v.type + ")" : "")) : null;
    }
    var m = get("materiels", id);
    return m ? m.nom : null;
  }

  // Ouvre ou fait évoluer un ticket : à chaque création/changement de statut d'un ticket,
  // on recalcule l'état du véhicule/matériel concerné à partir de TOUS ses tickets encore
  // ouverts (statut "nouveau" ou "en_cours") :
  //  - aucun ticket ouvert            -> état nominal (véhicule "service" / matériel "bon")
  //  - au moins un ticket ouvert      -> état dégradé (véhicule "maintenance" / matériel "moyen")
  //  - un ticket ouvert marqué "immobilise" (panne bloquante) -> état le plus grave
  //    (véhicule "hors_service" / matériel "a_remplacer"), qui prime sur les autres tickets ouverts.
  // Un changement d'état fait manuellement sur la fiche véhicule/matériel n'est écrasé qu'au
  // prochain événement sur un ticket (création, déplacement, clôture, suppression) : il n'y a
  // pas de recalcul en continu.
  function recalcEtatMateriel(type, id) {
    var ouverts = list("ticketsReparation").filter(function (t) {
      return t.materielType === type && t.materielId === id && (t.statut === "nouveau" || t.statut === "en_cours");
    });
    var immobilise = ouverts.some(function (t) { return !!t.immobilise; });
    if (type === "vehicule") {
      var statut = immobilise ? "hors_service" : (ouverts.length ? "maintenance" : "service");
      update("vehicules", id, { statut: statut });
    } else {
      var etat = immobilise ? "a_remplacer" : (ouverts.length ? "moyen" : "bon");
      update("materiels", id, { etat: etat });
    }
  }

  // -----------------------------------------------------------------------
  // Export / import de sauvegarde JSON (portabilité des données)
  // -----------------------------------------------------------------------

  function getBackupJson() { return JSON.stringify(getData(), null, 2); }

  // Date de la dernière sauvegarde manuelle (téléchargement JSON), conservée dans les réglages.
  function getLastBackupAt() {
    var d = getData();
    return (d.settings && d.settings.lastBackupAt) || null;
  }

  function exportBackup() {
    var data = getData();
    if (!data.settings) data.settings = {};
    data.settings.lastBackupAt = new Date().toISOString();
    save();
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "livraison-manager-sauvegarde-" + todayISO() + ".json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  // Remplace toutes les données par un objet de sauvegarde déjà lu (import manuel ou fichier lié).
  function importBackupObject(parsed) {
    Object.keys(DEFAULT_DATA).forEach(function (k) {
      if (parsed[k] === undefined) parsed[k] = JSON.parse(JSON.stringify(DEFAULT_DATA[k]));
    });
    migrateData(parsed);
    _cache = parsed;
    save();
  }

  function importBackup(file, callback) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        importBackupObject(JSON.parse(reader.result));
        callback(null);
      } catch (e) {
        callback(e);
      }
    };
    reader.onerror = function () { callback(new Error("Lecture du fichier impossible")); };
    reader.readAsText(file);
  }

  function resetAll() {
    _cache = JSON.parse(JSON.stringify(DEFAULT_DATA));
    save();
  }

  // -----------------------------------------------------------------------
  // Données de démonstration (insérées uniquement si la base est vide)
  // -----------------------------------------------------------------------

  function seedIfEmpty() {
    var data = getData();
    if (data.entrepots.length > 0) return false;

    var entrepots = [
      { id: uid("ent"), nom: "Entrepôt Paris Nord", adresse: "12 rue des Docks", ville: "Saint-Denis", codePostal: "93200", responsable: "Isabelle Roy", telephone: "01 42 55 10 20", email: "paris-nord@livraison.fr", capacite: 4000, x: 55, y: 21, rayonKm: 45, horaires: "6h - 20h", tags: [], notes: "" },
      { id: uid("ent"), nom: "Entrepôt Lyon", adresse: "8 avenue Jean Jaurès", ville: "Vénissieux", codePostal: "69200", responsable: "Karim Belkacem", telephone: "04 78 90 33 10", email: "lyon@livraison.fr", capacite: 2600, x: 76, y: 58, rayonKm: 35, horaires: "6h30 - 19h30", tags: [], notes: "" },
      { id: uid("ent"), nom: "Entrepôt Marseille", adresse: "45 chemin de la Madrague", ville: "Marseille", codePostal: "13015", responsable: "Nadia Fontaine", telephone: "04 91 60 22 18", email: "marseille@livraison.fr", capacite: 2200, x: 80, y: 86, rayonKm: 30, horaires: "6h - 19h", tags: [], notes: "" },
      { id: uid("ent"), nom: "Entrepôt Lille", adresse: "3 rue de l'Industrie", ville: "Lille", codePostal: "59000", responsable: "Thomas Lefebvre", telephone: "03 20 45 12 00", email: "lille@livraison.fr", capacite: 1800, x: 62, y: 5, rayonKm: 40, horaires: "6h - 19h", tags: [], notes: "" },
      { id: uid("ent"), nom: "Entrepôt Bordeaux", adresse: "22 quai de Brazza", ville: "Bordeaux", codePostal: "33100", responsable: "Julie Marchand", telephone: "05 56 40 15 60", email: "bordeaux@livraison.fr", capacite: 1900, x: 34, y: 68, rayonKm: 40, horaires: "6h30 - 19h", tags: [], notes: "" }
    ];
    entrepots.forEach(function (e) { data.entrepots.push(e); });

    var vehicules = [
      { id: uid("veh"), plaque: "AB-123-CD", type: "camionnette", entrepotId: entrepots[0].id, statut: "service", km: 48200, dateAchat: "2023-03-14", prochainEntretien: "2026-08-01", notes: "" },
      { id: uid("veh"), plaque: "EF-456-GH", type: "camionnette", entrepotId: entrepots[0].id, statut: "service", km: 61000, dateAchat: "2022-06-02", prochainEntretien: "2026-07-20", notes: "" },
      { id: uid("veh"), plaque: "IJ-789-KL", type: "velo_cargo", entrepotId: entrepots[0].id, statut: "maintenance", km: 3200, dateAchat: "2024-01-10", prochainEntretien: "2026-07-15", notes: "Frein arrière à revoir" },
      { id: uid("veh"), plaque: "MN-321-OP", type: "camion", entrepotId: entrepots[1].id, statut: "service", km: 92500, dateAchat: "2021-09-01", prochainEntretien: "2026-09-05", notes: "" },
      { id: uid("veh"), plaque: "QR-654-ST", type: "camionnette", entrepotId: entrepots[1].id, statut: "service", km: 34000, dateAchat: "2023-11-20", prochainEntretien: "2026-10-01", notes: "" },
      { id: uid("veh"), plaque: "UV-987-WX", type: "scooter", entrepotId: entrepots[2].id, statut: "service", km: 15400, dateAchat: "2024-02-18", prochainEntretien: "2026-08-12", notes: "" },
      { id: uid("veh"), plaque: "YZ-159-AB", type: "camionnette", entrepotId: entrepots[2].id, statut: "hors_service", km: 78000, dateAchat: "2020-05-05", prochainEntretien: "2026-07-10", notes: "Panne moteur, devis en cours" },
      { id: uid("veh"), plaque: "CD-753-EF", type: "camionnette", entrepotId: entrepots[3].id, statut: "service", km: 25600, dateAchat: "2024-04-22", prochainEntretien: "2026-11-01", notes: "" },
      { id: uid("veh"), plaque: "GH-951-IJ", type: "camion", entrepotId: entrepots[4].id, statut: "service", km: 55200, dateAchat: "2022-12-01", prochainEntretien: "2026-09-18", notes: "" }
    ];
    vehicules.forEach(function (v) { data.vehicules.push(v); });

    var livreurs = [
      // Jean est rattaché à 2 entrepôts (Paris Nord + Lille) pour illustrer le rattachement multi-entrepôts.
      { id: uid("liv"), prenom: "Jean", nom: "Dupont", telephone: "06 12 34 56 78", email: "jean.dupont@mail.fr", entrepotIds: [entrepots[0].id, entrepots[3].id], vehiculeId: vehicules[0].id, statut: "actif", dateEmbauche: "2021-04-01", permis: "B", zone: "Nord Paris / Saint-Denis", tags: [], notes: "" },
      { id: uid("liv"), prenom: "Marie", nom: "Curie", telephone: "06 22 33 44 55", email: "marie.curie@mail.fr", entrepotIds: [entrepots[0].id], vehiculeId: vehicules[1].id, statut: "actif", dateEmbauche: "2022-01-15", permis: "B", zone: "Paris intra-muros", tags: [], notes: "" },
      { id: uid("liv"), prenom: "Paul", nom: "Martin", telephone: "06 33 44 55 66", email: "paul.martin@mail.fr", entrepotIds: [entrepots[0].id], vehiculeId: vehicules[2].id, statut: "conge", dateEmbauche: "2023-06-10", permis: "A2", zone: "Centre Paris", tags: [], notes: "" },
      { id: uid("liv"), prenom: "Sophie", nom: "Bernard", telephone: "06 44 55 66 77", email: "sophie.bernard@mail.fr", entrepotIds: [entrepots[1].id], vehiculeId: vehicules[3].id, statut: "actif", dateEmbauche: "2020-09-01", permis: "C", zone: "Lyon agglomération", tags: [], notes: "" },
      { id: uid("liv"), prenom: "Ahmed", nom: "Benali", telephone: "06 55 66 77 88", email: "ahmed.benali@mail.fr", entrepotIds: [entrepots[1].id], vehiculeId: vehicules[4].id, statut: "actif", dateEmbauche: "2022-03-22", permis: "B", zone: "Villeurbanne / Bron", tags: [], notes: "" },
      { id: uid("liv"), prenom: "Chloé", nom: "Petit", telephone: "06 66 77 88 99", email: "chloe.petit@mail.fr", entrepotIds: [entrepots[2].id], vehiculeId: vehicules[5].id, statut: "actif", dateEmbauche: "2023-02-14", permis: "A", zone: "Marseille Nord", tags: [], notes: "" },
      { id: uid("liv"), prenom: "Nicolas", nom: "Girard", telephone: "06 77 88 99 00", email: "nicolas.girard@mail.fr", entrepotIds: [entrepots[2].id], vehiculeId: null, statut: "arret", dateEmbauche: "2021-11-05", permis: "B", zone: "Marseille Sud", tags: [], notes: "Arrêt maladie jusqu'au 15/07" },
      { id: uid("liv"), prenom: "Laura", nom: "Simon", telephone: "06 88 99 00 11", email: "laura.simon@mail.fr", entrepotIds: [entrepots[3].id], vehiculeId: vehicules[7].id, statut: "actif", dateEmbauche: "2023-08-01", permis: "B", zone: "Lille métropole", tags: [], notes: "" },
      { id: uid("liv"), prenom: "Thomas", nom: "Michel", telephone: "06 99 00 11 22", email: "thomas.michel@mail.fr", entrepotIds: [entrepots[4].id], vehiculeId: vehicules[8].id, statut: "actif", dateEmbauche: "2020-05-18", permis: "C", zone: "Bordeaux rive droite", tags: [], notes: "" }
    ];
    livreurs.forEach(function (l) { data.livreurs.push(l); });

    var materiels = [
      { id: uid("mat"), nom: "Bacs de livraison pliables 60L", categorie: "bacs", quantite: 850, entrepotId: entrepots[0].id, etat: "bon", notes: "" },
      { id: uid("mat"), nom: "Bacs isothermes", categorie: "bacs", quantite: 220, entrepotId: entrepots[0].id, etat: "bon", notes: "" },
      { id: uid("mat"), nom: "Diables / chariots", categorie: "chariots", quantite: 34, entrepotId: entrepots[0].id, etat: "moyen", notes: "6 unités à réviser" },
      { id: uid("mat"), nom: "Scanners codes-barres", categorie: "scanners", quantite: 18, entrepotId: entrepots[0].id, etat: "bon", notes: "" },
      { id: uid("mat"), nom: "Bacs de livraison pliables 60L", categorie: "bacs", quantite: 640, entrepotId: entrepots[1].id, etat: "bon", notes: "" },
      { id: uid("mat"), nom: "Diables / chariots", categorie: "chariots", quantite: 21, entrepotId: entrepots[1].id, etat: "bon", notes: "" },
      { id: uid("mat"), nom: "Scanners codes-barres", categorie: "scanners", quantite: 12, entrepotId: entrepots[1].id, etat: "a_remplacer", notes: "3 écrans fissurés" },
      { id: uid("mat"), nom: "Bacs de livraison pliables 60L", categorie: "bacs", quantite: 510, entrepotId: entrepots[2].id, etat: "moyen", notes: "" },
      { id: uid("mat"), nom: "Gilets et EPI", categorie: "autre", quantite: 60, entrepotId: entrepots[2].id, etat: "bon", notes: "" },
      { id: uid("mat"), nom: "Bacs de livraison pliables 60L", categorie: "bacs", quantite: 380, entrepotId: entrepots[3].id, etat: "bon", notes: "" },
      { id: uid("mat"), nom: "Bacs de livraison pliables 60L", categorie: "bacs", quantite: 400, entrepotId: entrepots[4].id, etat: "bon", notes: "" },
      { id: uid("mat"), nom: "Diables / chariots", categorie: "chariots", quantite: 15, entrepotId: entrepots[4].id, etat: "bon", notes: "" }
    ];
    materiels.forEach(function (m) { data.materiels.push(m); });

    // Génère ~2.5 mois de livraisons de démonstration
    var rand = mulberry32(1234);
    var startDate = new Date();
    startDate.setDate(startDate.getDate() - 75);
    for (var d = 0; d < 75; d++) {
      var date = new Date(startDate);
      date.setDate(date.getDate() + d);
      var iso = date.toISOString().slice(0, 10);
      var dow = date.getDay();
      if (dow === 0) continue; // pas de livraison le dimanche
      entrepots.forEach(function (ent) {
        var entLivreurs = livreurs.filter(function (l) { return l.entrepotIds.indexOf(ent.id) !== -1 && l.statut === "actif"; });
        entLivreurs.forEach(function (l) {
          if (rand() < 0.12) return; // jour d'absence occasionnel
          var nbLiv = Math.round(18 + rand() * 42);
          var nbBacs = Math.round(nbLiv * (1.6 + rand() * 0.8));
          var km = Math.round((40 + rand() * 90) * 10) / 10;
          var incidents = rand() < 0.08 ? 1 : (rand() < 0.015 ? 2 : 0);
          data.livraisons.push({
            id: uid("livr"),
            date: iso,
            entrepotId: ent.id,
            entrepotNom: ent.nom,
            livreurId: l.id,
            livreurNom: livreurNomComplet(l),
            nbLivraisons: nbLiv,
            nbBacs: nbBacs,
            km: km,
            incidents: incidents,
            commentaire: "",
            source: "demo"
          });
        });
      });
    }

    // Paliers basés sur la moyenne quotidienne de bacs livrés (bacs de la période ÷ jours travaillés).
    data.primesTiers = [
      { id: uid("pt"), seuilBacsJour: 60, montant: 40, label: "Palier 1" },
      { id: uid("pt"), seuilBacsJour: 90, montant: 90, label: "Palier 2" },
      { id: uid("pt"), seuilBacsJour: 120, montant: 150, label: "Palier 3" }
    ];

    // Tickets de réparation de démonstration, cohérents avec les statuts déjà seedés
    // ci-dessus (ex : IJ-789-KL est en "maintenance" -> un ticket "en_cours" lui correspond).
    function isoDaysAgo(n) { var d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); }
    data.ticketsReparation = [
      {
        id: uid("tik"), ticketNumber: 3, nature: "reparation", materielType: "vehicule", materielId: vehicules[2].id, materielLabel: vehicules[2].plaque,
        titre: "Frein arrière à réviser", description: "Bruit anormal au freinage signalé par le livreur.",
        priorite: "normale", immobilise: false, statut: "en_cours",
        creePar: "Isabelle Roy", dateCreation: isoDaysAgo(10),
        reparateur: "Cycles Dupuis", dateDebut: isoDaysAgo(7), dateFin: "", cout: "", compteRendu: ""
      },
      {
        id: uid("tik"), ticketNumber: 6, nature: "reparation", materielType: "vehicule", materielId: vehicules[6].id, materielLabel: vehicules[6].plaque,
        titre: "Panne moteur", description: "Le véhicule ne démarre plus, devis en cours chez le garagiste.",
        priorite: "urgente", immobilise: true, statut: "nouveau",
        creePar: "Nadia Fontaine", dateCreation: isoDaysAgo(3),
        reparateur: "", dateDebut: "", dateFin: "", cout: "", compteRendu: ""
      },
      {
        id: uid("tik"), ticketNumber: 5, nature: "reparation", materielType: "materiel", materielId: materiels[6].id, materielLabel: materiels[6].nom,
        titre: "3 scanners à écran fissuré", description: "Écrans fissurés, lecture des codes-barres devenue impossible sur 3 appareils.",
        priorite: "haute", immobilise: true, statut: "nouveau",
        creePar: "Karim Belkacem", dateCreation: isoDaysAgo(5),
        reparateur: "", dateDebut: "", dateFin: "", cout: "", compteRendu: ""
      },
      {
        id: uid("tik"), ticketNumber: 4, nature: "reparation", materielType: "materiel", materielId: materiels[2].id, materielLabel: materiels[2].nom,
        titre: "Révision de 6 chariots (roues à changer)", description: "Roulettes usées sur 6 diables, gênant la manutention.",
        priorite: "normale", immobilise: false, statut: "en_cours",
        creePar: "Isabelle Roy", dateCreation: isoDaysAgo(6),
        reparateur: "Atelier interne", dateDebut: isoDaysAgo(4), dateFin: "", cout: "", compteRendu: ""
      },
      {
        id: uid("tik"), ticketNumber: 1, nature: "reparation", materielType: "vehicule", materielId: vehicules[0].id, materielLabel: vehicules[0].plaque,
        titre: "Révision des 50 000 km", description: "Révision constructeur programmée.",
        priorite: "normale", immobilise: false, statut: "termine",
        creePar: "Isabelle Roy", dateCreation: isoDaysAgo(20),
        reparateur: "Garage Central Saint-Denis", dateDebut: isoDaysAgo(19), dateFin: isoDaysAgo(16),
        cout: 340, compteRendu: "Vidange, plaquettes de frein changées, contrôle général effectué. Véhicule remis en service."
      },
      {
        id: uid("tik"), ticketNumber: 2, nature: "reparation", materielType: "vehicule", materielId: vehicules[8].id, materielLabel: vehicules[8].plaque,
        titre: "Bruit suspect signalé", description: "Bruit inhabituel signalé par le livreur au niveau de la boîte de vitesses.",
        priorite: "basse", immobilise: false, statut: "annule",
        creePar: "Julie Marchand", dateCreation: isoDaysAgo(15),
        reparateur: "Garage Sud-Ouest Auto", dateDebut: isoDaysAgo(14), dateFin: isoDaysAgo(14),
        cout: "", compteRendu: "Aucun défaut trouvé après contrôle, ticket annulé."
      }
    ];
    if (!data.settings) data.settings = {};
    data.settings.nextTicketNumber = 7;
    ensureAttributionsIn(data);

    save();
    return true;
  }

  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // -----------------------------------------------------------------------
  // Export public
  // -----------------------------------------------------------------------

  global.DB = {
    uid: uid,
    normalizeStr: normalizeStr,
    todayISO: todayISO,
    fmtEUR: fmtEUR,
    fmtNum: fmtNum,
    fmtDate: fmtDate,
    fmtTicketRef: fmtTicketRef,
    nextTicketNumber: nextTicketNumber,
    getData: getData,
    save: save,
    list: list,
    get: get,
    add: add,
    bulkAdd: bulkAdd,
    update: update,
    remove: remove,
    bulkRemove: bulkRemove,
    listeItems: listeItems,
    listeLabel: listeLabel,
    addListeItem: addListeItem,
    updateListeItem: updateListeItem,
    removeListeItem: removeListeItem,
    setListeItemColor: setListeItemColor,
    logHistorique: logHistorique,
    summarizeFieldChanges: summarizeFieldChanges,
    getPlanningReglages: getPlanningReglages,
    planningSousEffectif: planningSousEffectif,
    planningAlertes: planningAlertes,
    isoAddDays: isoAddDays,
    savePlanningReglages: savePlanningReglages,
    planningEntreeFor: planningEntreeFor,
    upsertPlanningEntree: upsertPlanningEntree,
    bulkUpsertPlanningEntree: bulkUpsertPlanningEntree,
    removePlanningEntree: removePlanningEntree,
    demandeAbsencePour: demandeAbsencePour,
    retardPourLivraison: retardPourLivraison,
    upsertRetard: upsertRetard,
    removeRetard: removeRetard,
    retardClientIds: retardClientIds,
    entrepotNom: entrepotNom,
    livreurNom: livreurNom,
    livreurNomComplet: livreurNomComplet,
    clientNom: clientNom,
    resolveClientByName: resolveClientByName,
    resolveEntrepotByName: resolveEntrepotByName,
    resolveLivreurByName: resolveLivreurByName,
    livreurAEntrepot: livreurAEntrepot,
    livreurEmbaucheLe: livreurEmbaucheLe,
    daysBetweenIso: daysBetweenIso,
    soldeConges: soldeConges,
    congesDepasses: congesDepasses,
    livreurEcheances: livreurEcheances,
    toutesEcheancesLivreurs: toutesEcheancesLivreurs,
    vehiculeEntretienKm: vehiculeEntretienKm,
    syncAttribution: syncAttribution,
    attributionsVehicule: attributionsVehicule,
    attributionsLivreur: attributionsLivreur,
    getControleIgnores: getControleIgnores,
    setControleIgnore: setControleIgnore,
    clearControleIgnores: clearControleIgnores,
    reattachOrphanLivraisons: reattachOrphanLivraisons,
    reattachOrphanLivraisonsEntrepot: reattachOrphanLivraisonsEntrepot,
    ENTREPOT_TOUS: ENTREPOT_TOUS,
    vehiculesDisponibles: vehiculesDisponibles,
    computePrimePeriode: computePrimePeriode,
    materielLabel: materielLabel,
    recalcEtatMateriel: recalcEtatMateriel,
    exportBackup: exportBackup,
    importBackup: importBackup,
    importBackupObject: importBackupObject,
    getBackupJson: getBackupJson,
    getLastBackupAt: getLastBackupAt,
    onSave: onSave,
    resetAll: resetAll,
    seedIfEmpty: seedIfEmpty,
    init: init,
    flushNow: flushNow,
    onSaveError: onSaveError
  };
})(typeof window !== "undefined" ? window : globalThis);


/* ==== js/nav.js ==== */
/*!
 * nav.js - Construit la coquille de l'application (sidebar + barre du haut)
 * et fournit un petit jeu d'icônes SVG en ligne (aucune dépendance externe / police d'icônes).
 */
(function (global) {
  "use strict";

  var ICONS = {
    logo: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 16.5V7.8c0-.5.3-.9.8-1L11.2 4c.5-.2 1.1-.2 1.6 0l7.4 2.8c.5.2.8.6.8 1v8.7"/><path d="M3 16.5 12 20l9-3.5"/><path d="M12 20v-8"/><path d="M3 8.5 12 12l9-3.5"/></svg>',
    dashboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
    entrepot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21V10l9-6 9 6v11"/><path d="M3 10h18"/><path d="M9 21v-6h6v6"/></svg>',
    livreur: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.2"/><path d="M4.5 21c1-4 4-6 7.5-6s6.5 2 7.5 6"/></svg>',
    materiel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8V6.5a1 1 0 0 0-.5-.87l-8-4.5a1 1 0 0 0-1 0l-8 4.5a1 1 0 0 0-.5.87V17.5a1 1 0 0 0 .5.87l8 4.5a1 1 0 0 0 1 0l8-4.5a1 1 0 0 0 .5-.87V16"/><path d="M3.3 7 12 12l8.7-5"/><path d="M12 22V12"/><path d="M17.5 4.5 8 10"/></svg>',
    analyse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V10"/><path d="M11 20V4"/><path d="M18 20v-7"/><path d="M2.5 20h19"/></svg>',
    zones: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.4"/></svg>',
    primes: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9 9.5c0-1 1-1.8 3-1.8s3 .8 3 1.6-1 1.3-3 1.7-3 .9-3 1.8 1 1.7 3 1.7 3-.7 3-1.7"/></svg>',
    menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M3 12h18"/><path d="M3 18h18"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 21h16"/></svg>',
    upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21V9"/><path d="m7 14 5-5 5 5"/><path d="M4 3h16"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>',
    truck: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="6" width="13" height="11"/><path d="M14 10h4l3 3.5V17h-7z"/><circle cx="6" cy="19" r="1.6"/><circle cx="17.5" cy="19" r="1.6"/></svg>',
    box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8V6.5a1 1 0 0 0-.5-.87l-8-4.5a1 1 0 0 0-1 0l-8 4.5a1 1 0 0 0-.5.87V17.5a1 1 0 0 0 .5.87l8 4.5a1 1 0 0 0 1 0l8-4.5a1 1 0 0 0 .5-.87V16"/><path d="M3.3 7 12 12l8.7-5"/><path d="M12 22V12"/></svg>',
    euro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18.5 6.5A6.5 6.5 0 1 0 18.5 17.5"/><path d="M4 10h11"/><path d="M4 14h9"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 6-12 12"/><path d="m6 6 12 12"/></svg>',
    empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8V6.5a1 1 0 0 0-.5-.87l-8-4.5a1 1 0 0 0-1 0l-8 4.5a1 1 0 0 0-.5.87V17.5a1 1 0 0 0 .5.87l8 4.5a1 1 0 0 0 1 0l8-4.5a1 1 0 0 0 .5-.87V16"/><path d="M3.3 7 12 12l8.7-5"/><path d="M12 22V12"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5L20 7"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.6 2.4H5a2.6 2.6 0 0 0-2.6 2.6v7.6c0 .7.3 1.3.8 1.8l9 9c1 1 2.6 1 3.6 0l6.2-6.2c1-1 1-2.6 0-3.6l-9-9c-.5-.5-1.1-.8-1.8-.8Z"/><circle cx="7.6" cy="7.6" r="1.4" fill="currentColor" stroke="none"/></svg>',
    wrench: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.6 4.6L2.8 17.2a1.8 1.8 0 0 0 2.5 2.5l6.3-6.3a4 4 0 0 0 4.6-5.6l-2.6 2.6-2.4-.6-.6-2.4Z"/></svg>',
    dragHandle: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="8" cy="6" r="1.6"/><circle cx="16" cy="6" r="1.6"/><circle cx="8" cy="12" r="1.6"/><circle cx="16" cy="12" r="1.6"/><circle cx="8" cy="18" r="1.6"/><circle cx="16" cy="18" r="1.6"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.4 12S5 5.2 12 5.2 22.6 12 22.6 12 19 18.8 12 18.8 1.4 12 1.4 12Z"/><circle cx="12" cy="12" r="3.2"/></svg>',
    trend: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17 9.5 10.5l4 4L21 6.5"/><path d="M21 12V6.5h-5.5"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M8 3v4"/><path d="M16 3v4"/></svg>',
    wand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20 16 8"/><path d="M14 4l.8 1.7L16.5 6.5l-1.7.8-.8 1.7-.8-1.7-1.7-.8 1.7-.8Z"/><path d="M19.5 11l.6 1.3 1.3.6-1.3.6-.6 1.3-.6-1.3-1.3-.6 1.3-.6Z"/></svg>',
    chevronLeft: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg>',
    chevronRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
    retard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="13" r="8"/><path d="M11 9v4l2.6 1.8"/><path d="M8.5 2.5h5"/><path d="M20 6l1.5-1.5"/></svg>',
    clients: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8.5" cy="7.5" r="3"/><path d="M2 19.5c.8-3.4 3.2-5.3 6.5-5.3s5.7 1.9 6.5 5.3"/><circle cx="17" cy="8.3" r="2.3"/><path d="M15.6 14.4c2.2.5 3.8 2.1 4.4 4.6"/></svg>',
    historique: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 8v4l3 2"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    move: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.1 0l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7"/></svg>',
    phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 4h3.4l1.6 4.3-2 1.6a11.4 11.4 0 0 0 5.6 5.6l1.6-2 4.3 1.6v3.4a1.6 1.6 0 0 1-1.7 1.6A16.7 16.7 0 0 1 2.9 5.7 1.6 1.6 0 0 1 4.5 4Z"/></svg>'
  };

  var NAV_ITEMS = [
    { key: "dashboard", href: "#/dashboard", label: "Tableau de bord", icon: "dashboard" },
    { key: "entrepots", href: "#/entrepots", label: "Entrepôts", icon: "entrepot" },
    { key: "livreurs", href: "#/livreurs", label: "Livreurs", icon: "livreur" },
    { key: "planning", href: "#/planning", label: "Planning", icon: "calendar" },
    { key: "performance", href: "#/performance", label: "Performance livreurs", icon: "trend" },
    { key: "materiel", href: "#/materiel", label: "Matériel", icon: "materiel" },
    { key: "reparations", href: "#/reparations", label: "Réparations", icon: "wrench" },
    { key: "analyse", href: "#/analyse", label: "Analyse", icon: "analyse" },
    { key: "retards", href: "#/retards", label: "Retards", icon: "retard" },
    { key: "clients", href: "#/clients", label: "Clients", icon: "clients" },
    { key: "zones", href: "#/zones", label: "Zones géographiques", icon: "zones" },
    { key: "primes", href: "#/primes", label: "Primes", icon: "primes" },
    { key: "annexes", href: "#/annexes", label: "Annexes", icon: "tag" },
    { key: "historique", href: "#/historique", label: "Historique", icon: "historique" }
  ];

  function icon(name) {
    return ICONS[name] || "";
  }

  function initShell(opts) {
    opts = opts || {};
    var shell = document.getElementById("appShell");
    if (!shell) return null;

    var navHtml = NAV_ITEMS.map(function (item) {
      var active = item.key === opts.active ? " active" : "";
      return '<a href="' + item.href + '" class="' + active.trim() + '">' + icon(item.icon) + '<span>' + item.label + "</span></a>";
    }).join("");

    shell.innerHTML =
      '<aside class="sidebar" id="sidebar">' +
        '<div class="sidebar-brand"><div class="logo-mark">' + icon("logo") + '</div><div><div>LivraisonManager</div><span class="brand-sub">Gestion 100% hors-ligne</span></div></div>' +
        '<nav class="sidebar-nav">' +
          '<div class="nav-section-label">Exploitation</div>' +
          navHtml +
        '</nav>' +
        '<div class="sidebar-footer">' +
          '<div class="flex gap-8" style="margin-bottom:8px;">' +
            '<button class="btn btn-ghost btn-sm" id="btnExport" style="color:#b7bede;" title="Exporter une sauvegarde JSON">' + icon("download") + " Sauvegarder</button>" +
          '</div>' +
          '<div class="flex gap-8">' +
            '<button class="btn btn-ghost btn-sm" id="btnImport" style="color:#b7bede;" title="Restaurer une sauvegarde JSON">' + icon("upload") + " Restaurer</button>" +
            '<input type="file" id="importFile" accept="application/json" style="display:none" />' +
          '</div>' +
          '<div class="sidebar-tools" id="sidebarTools"></div>' +
          '<div class="backup-status" id="backupStatus"></div>' +
          '<div style="margin-top:6px;">Données stockées localement dans ce navigateur.</div>' +
        '</div>' +
      '</aside>' +
      '<div class="main-area">' +
        '<header class="topbar">' +
          '<div class="flex gap-14" style="align-items:center;">' +
            '<button class="menu-toggle" id="menuToggle">' + icon("menu") + '</button>' +
            '<div><h1>' + (opts.title || "") + '</h1>' + (opts.subtitle ? '<div class="topbar-meta">' + opts.subtitle + '</div>' : '') + '</div>' +
          '</div>' +
          '<div class="topbar-search" id="topbarSearch"></div>' +
          '<div class="topbar-actions" id="topbarActions"></div>' +
        '</header>' +
        '<div id="backupBanner"></div>' +
        '<main class="content" id="content"></main>' +
      '</div>';

    var menuToggle = document.getElementById("menuToggle");
    var sidebar = document.getElementById("sidebar");
    if (menuToggle && sidebar) {
      menuToggle.addEventListener("click", function () { sidebar.classList.toggle("open"); });
    }

    var btnExport = document.getElementById("btnExport");
    if (btnExport) btnExport.addEventListener("click", function () { global.DB.exportBackup(); toast("Sauvegarde téléchargée.", "success"); if (global.LMTools) global.LMTools.refreshStatus(); });

    var btnImport = document.getElementById("btnImport");
    var importFile = document.getElementById("importFile");
    if (btnImport && importFile) {
      btnImport.addEventListener("click", function () { importFile.click(); });
      importFile.addEventListener("change", function (e) {
        var file = e.target.files[0];
        if (!file) return;
        // Utilise la modale maison (confirmDialog) plutôt que le confirm() natif du navigateur :
        // ce dernier est bloqué / répond silencieusement "annulé" dans certains contextes web-view
        // sandboxés (ex : ouverture du fichier HTML depuis l'app Fichiers sur iPhone), ce qui
        // empêchait la restauration de se lancer sans aucun message d'erreur pour l'utilisateur.
        confirmDialog(
          "Restaurer cette sauvegarde remplacera <strong>toutes les données actuelles</strong>. Continuer ?",
          function () {
            global.DB.importBackup(file, function (err) {
              if (err) { toast("Erreur : fichier de sauvegarde invalide.", "danger"); return; }
              toast("Sauvegarde restaurée. Rechargement…", "success");
              setTimeout(function () { location.reload(); }, 900);
            });
          }
        );
        importFile.value = ""; // permet de resélectionner le même fichier si besoin (ex : après annulation)
      });
    }

    return document.getElementById("content");
  }

  function toast(message, type) {
    var stack = document.querySelector(".toast-stack");
    if (!stack) {
      stack = document.createElement("div");
      stack.className = "toast-stack";
      document.body.appendChild(stack);
    }
    var el = document.createElement("div");
    el.className = "toast" + (type ? " toast-" + type : "");
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(function () {
      el.style.transition = "opacity 200ms ease";
      el.style.opacity = "0";
      setTimeout(function () { el.remove(); }, 220);
    }, 2600);
  }

  // ---------------------------------------------------------------------
  // Modal générique réutilisable par toutes les pages
  // ---------------------------------------------------------------------
  function openModal(opts) {
    opts = opts || {};
    closeModal(); // une seule modale à la fois

    var overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.id = "activeModalOverlay";

    var modal = document.createElement("div");
    modal.className = "modal" + (opts.wide ? " modal-wide" : "");

    modal.innerHTML =
      '<div class="modal-header"><h2>' + (opts.title || "") + '</h2>' +
      '<button class="modal-close" type="button" aria-label="Fermer">' + icon("close") + '</button></div>' +
      '<div class="modal-body">' + (opts.bodyHtml || "") + '</div>' +
      (opts.footerHtml ? '<div class="modal-footer">' + opts.footerHtml + '</div>' : '');

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    overlay.querySelector(".modal-close").addEventListener("click", closeModal);
    overlay.addEventListener("mousedown", function (e) { if (e.target === overlay) closeModal(); });
    document.addEventListener("keydown", escHandler);

    if (typeof opts.onMount === "function") opts.onMount(modal);
    return { overlay: overlay, modal: modal };
  }

  function escHandler(e) {
    if (e.key === "Escape") closeModal();
  }

  function closeModal() {
    var existing = document.getElementById("activeModalOverlay");
    if (existing) existing.remove();
    document.removeEventListener("keydown", escHandler);
  }

  function confirmDialog(message, onConfirm) {
    openModal({
      title: "Confirmation",
      bodyHtml: '<p style="margin:0;">' + message + '</p>',
      footerHtml: '<button class="btn btn-secondary" id="cdCancel">Annuler</button><button class="btn btn-danger" id="cdOk">Confirmer</button>',
      onMount: function (modal) {
        modal.querySelector("#cdCancel").addEventListener("click", closeModal);
        modal.querySelector("#cdOk").addEventListener("click", function () { closeModal(); onConfirm(); });
      }
    });
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return "";
    return str.toString()
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // ---------------------------------------------------------------------
  // Export PDF : l'application restant 100% hors-ligne et sans aucune
  // dépendance externe, on ne génère pas de binaire PDF nous-mêmes. On ouvre
  // à la place un document HTML imprimable au design soigné (reprenant la
  // charte graphique de l'application) dans un nouvel onglet, puis on
  // déclenche window.print() : l'utilisateur choisit "Enregistrer au format
  // PDF" dans la boîte de dialogue native du navigateur, ce qui fonctionne
  // intégralement hors-ligne sans bibliothèque tierce.
  // ---------------------------------------------------------------------
  var PRINT_CSS =
    '*{box-sizing:border-box;}' +
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:#1c2333;margin:0;padding:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact;}' +
    '.pr-page{max-width:1000px;margin:0 auto;padding:30px 34px 10px;}' +
    '.pr-header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #3454d1;padding-bottom:16px;margin-bottom:22px;}' +
    '.pr-header-left{display:flex;align-items:center;gap:12px;}' +
    '.pr-logo{width:42px;height:42px;border-radius:10px;background:linear-gradient(135deg,#3454d1,#263c9e);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:15px;flex-shrink:0;}' +
    '.pr-company{font-weight:700;font-size:16px;color:#1c2333;}' +
    '.pr-app{font-size:11.5px;color:#6b7280;margin-top:1px;}' +
    '.pr-header-right{text-align:right;}' +
    '.pr-title{font-size:19px;font-weight:700;color:#263c9e;}' +
    '.pr-subtitle{font-size:12px;color:#6b7280;margin-top:3px;white-space:pre-line;}' +
    '.pr-gendate{font-size:10.5px;color:#9aa1b1;margin-top:8px;}' +
    '.pr-kpis{display:flex;gap:12px;margin-bottom:20px;flex-wrap:wrap;}' +
    '.pr-kpi{flex:1;min-width:120px;background:#f9fafc;border:1px solid #e3e7f0;border-radius:10px;padding:11px 13px;}' +
    '.pr-kpi-label{font-size:10px;color:#6b7280;text-transform:uppercase;letter-spacing:.03em;}' +
    '.pr-kpi-value{font-size:19px;font-weight:700;color:#1c2333;margin-top:2px;}' +
    '.pr-section-title{font-size:12.5px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;color:#263c9e;margin:20px 0 9px;padding-top:4px;}' +
    'table.pr-table{width:100%;border-collapse:collapse;font-size:11.5px;}' +
    'table.pr-table th{background:#3454d1;color:#fff;text-align:left;padding:7px 9px;font-weight:600;}' +
    'table.pr-table td{padding:6px 9px;border-bottom:1px solid #e3e7f0;vertical-align:top;}' +
    'table.pr-table tr:nth-child(even) td{background:#f9fafc;}' +
    'table.pr-table tr{page-break-inside:avoid;}' +
    '.pr-desc{font-size:10px;color:#6b7280;margin-top:2px;font-weight:400;}' +
    '.pr-badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:600;white-space:nowrap;}' +
    '.pr-badge-neutral{background:#e3e7f0;color:#1c2333;}' +
    '.pr-badge-primary{background:#e8ecfd;color:#263c9e;}' +
    '.pr-badge-accent{background:#e3faf6;color:#0d8f80;}' +
    '.pr-badge-success{background:#e6f7f1;color:#128a5f;}' +
    '.pr-badge-warning{background:#fdf3e3;color:#a86d0d;}' +
    '.pr-badge-danger{background:#fbe9e9;color:#b83636;}' +
    '.pr-badge-info{background:#e8f2fc;color:#25629f;}' +
    '.pr-empty{padding:18px;text-align:center;color:#9aa1b1;font-size:12.5px;background:#f9fafc;border:1px dashed #ccd3e3;border-radius:10px;}' +
    '.pr-footer{margin-top:26px;padding-top:12px;border-top:1px solid #e3e7f0;font-size:10px;color:#9aa1b1;text-align:center;}' +
    '.pr-pagebreak{page-break-before:always;}' +
    '.pr-kpi-sub{font-size:10px;color:#6b7280;margin-top:3px;font-weight:600;}' +
    '.pr-kpi-sub.up{color:#128a5f;}.pr-kpi-sub.down{color:#b83636;}' +
    '.pr-hbars{display:flex;flex-direction:column;gap:5px;margin:4px 0 12px;}' +
    '.pr-hb{display:grid;grid-template-columns:150px 1fr 90px;align-items:center;gap:10px;font-size:11px;page-break-inside:avoid;}' +
    '.pr-hb-l{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;}' +
    '.pr-hb-t{height:10px;border-radius:99px;background:#eef1f7;overflow:hidden;display:block;}' +
    '.pr-hb-f{display:block;height:100%;border-radius:99px;}' +
    '.pr-hb-stack{display:flex;}' +
    '.pr-hb-v{text-align:right;color:#374151;font-weight:600;white-space:nowrap;}' +
    '.pr-chart{margin:4px 0 14px;page-break-inside:avoid;}' +
    '.pr-legend{display:flex;gap:16px;font-size:10.5px;color:#374151;margin-bottom:4px;}' +
    '.pr-legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px;vertical-align:-1px;}' +
    '.pr-two{display:grid;grid-template-columns:1fr 1fr;gap:22px;align-items:start;}' +
    '.pr-sub{font-size:11.5px;font-weight:700;margin:14px 0 6px;color:#1c2333;}' +
    '.pr-avoid{page-break-inside:avoid;}' +
    '.pr-table td.num,.pr-table th.num{text-align:right;}' +
    '@page{margin:13mm 12mm;}' +
    '@media print{.pr-page{padding:0;max-width:none;}}';

  // Aides de mise en page pour les rapports PDF : barres horizontales, barres segmentées et
  // histogrammes SVG, pour que les graphiques de l'application figurent aussi dans les exports.
  var PR_COL = { early: "#25629f", ontime: "#128a5f", late: "#b83636", primary: "#3454d1", muted: "#9aa1b1" };
  function prBars(items, opts) {
    opts = opts || {};
    var max = 0;
    items.forEach(function (it) { if (it.value > max) max = it.value; });
    if (!max) max = 1;
    return '<div class="pr-hbars">' + items.map(function (it) {
      var w = Math.max(it.value > 0 ? 2 : 0, Math.round(it.value / max * 100));
      return '<div class="pr-hb"><span class="pr-hb-l" title="' + escapeHtml(it.label) + '">' + escapeHtml(it.label) + '</span>' +
        '<span class="pr-hb-t"><span class="pr-hb-f" style="width:' + w + '%;background:' + (it.color || opts.color || PR_COL.primary) + ';"></span></span>' +
        '<span class="pr-hb-v">' + (it.text != null ? it.text : it.value) + '</span></div>';
    }).join("") + '</div>';
  }
  // Barres 100 % segmentées : items = [{ label, parts: [{ value, color, title }], text }]
  function prStack(items) {
    return '<div class="pr-hbars">' + items.map(function (it) {
      return '<div class="pr-hb"><span class="pr-hb-l" title="' + escapeHtml(it.label) + '">' + escapeHtml(it.label) + '</span>' +
        '<span class="pr-hb-t pr-hb-stack">' + it.parts.map(function (p) {
          return p.value > 0 ? '<span style="flex:' + p.value + ';background:' + p.color + ';" title="' + escapeHtml(p.title || "") + '"></span>' : "";
        }).join("") + '</span>' +
        '<span class="pr-hb-v">' + (it.text != null ? it.text : "") + '</span></div>';
    }).join("") + '</div>';
  }
  // Histogramme SVG (colonnes groupées ou empilées). series = [{ name, color, data }].
  function prColumns(labels, series, opts) {
    opts = opts || {};
    var W = 720, H = opts.height || 170, pl = 34, pr = 6, pt = 8, pb = 22;
    var n = labels.length;
    if (!n) return "";
    var stacked = opts.stacked !== false && series.length > 1;
    var max = 0;
    for (var i = 0; i < n; i++) {
      var tot = 0;
      series.forEach(function (s) { var v = Number(s.data[i]) || 0; if (stacked) tot += v; else if (v > tot) tot = v; });
      if (tot > max) max = tot;
    }
    if (!max) max = 1;
    var mag = Math.pow(10, Math.floor(Math.log(max) / Math.LN10));
    var nice = [1, 2, 2.5, 5, 10].map(function (m) { return m * mag; }).filter(function (v) { return v >= max; })[0] || max;
    var plotW = W - pl - pr, plotH = H - pt - pb;
    var slot = plotW / n, bw = Math.max(1, Math.min(26, slot * 0.7));
    var g = '';
    for (var t = 0; t <= 4; t++) {
      var y = pt + plotH - (nice / 4 * t) / nice * plotH;
      g += '<line x1="' + pl + '" x2="' + (W - pr) + '" y1="' + y + '" y2="' + y + '" stroke="#e3e7f0" stroke-width="1"/>' +
        '<text x="' + (pl - 5) + '" y="' + (y + 3) + '" text-anchor="end" font-size="9" fill="#6b7280">' + (Math.round(nice / 4 * t * 10) / 10).toLocaleString("fr-FR") + '</text>';
    }
    var every = Math.max(1, Math.ceil(n / 16));
    for (var k = 0; k < n; k++) {
      var cx = pl + slot * k + slot / 2;
      if (stacked) {
        var acc = 0;
        series.forEach(function (s) {
          var v = Number(s.data[k]) || 0;
          if (v <= 0) return;
          var h = v / nice * plotH;
          g += '<rect x="' + (cx - bw / 2) + '" y="' + (pt + plotH - (acc + v) / nice * plotH) + '" width="' + bw + '" height="' + h + '" fill="' + s.color + '"/>';
          acc += v;
        });
      } else {
        var gw = bw / series.length;
        series.forEach(function (s, si) {
          var v = Number(s.data[k]) || 0;
          if (v <= 0) return;
          var h = v / nice * plotH;
          g += '<rect x="' + (cx - bw / 2 + si * gw) + '" y="' + (pt + plotH - h) + '" width="' + gw + '" height="' + h + '" fill="' + s.color + '"/>';
        });
      }
      if (k % every === 0) g += '<text x="' + cx + '" y="' + (H - 7) + '" text-anchor="middle" font-size="9" fill="#6b7280">' + escapeHtml(labels[k]) + '</text>';
    }
    var legend = series.length > 1 ? '<div class="pr-legend">' + series.map(function (s) { return '<span><i style="background:' + s.color + ';"></i>' + escapeHtml(s.name) + '</span>'; }).join("") + '</div>' : "";
    return '<div class="pr-chart">' + legend + '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="display:block;font-family:inherit;">' + g + '</svg></div>';
  }

  function printReport(title, bodyHtml, opts) {
    opts = opts || {};
    var data = (global.DB && global.DB.getData) ? global.DB.getData() : {};
    var entreprise = (data.settings && data.settings.entrepriseName) || "LivraisonManager";
    var now = new Date();
    var genDate = now.toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric" }) +
      " à " + now.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    var win = window.open("", "_blank");
    if (!win) {
      toast("Merci d'autoriser les fenêtres pop-up de ce site pour exporter en PDF.", "danger");
      return null;
    }
    var html =
      '<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>' + escapeHtml(title) + '</title>' +
      '<style>' + PRINT_CSS + '</style></head><body>' +
        '<div class="pr-page">' +
          '<header class="pr-header">' +
            '<div class="pr-header-left"><div class="pr-logo">LM</div><div><div class="pr-company">' + escapeHtml(entreprise) + '</div><div class="pr-app">LivraisonManager — Gestion de livraison</div></div></div>' +
            '<div class="pr-header-right"><div class="pr-title">' + escapeHtml(title) + '</div>' +
              (opts.subtitle ? '<div class="pr-subtitle">' + opts.subtitle + '</div>' : '') +
              '<div class="pr-gendate">Généré le ' + genDate + '</div>' +
            '</div>' +
          '</header>' +
          bodyHtml +
          '<footer class="pr-footer">Document généré automatiquement par LivraisonManager — usage interne.</footer>' +
        '</div>' +
        '<script>window.onload = function () { setTimeout(function () { window.print(); }, 250); };<\/script>' +
      '</body></html>';
    win.document.open();
    win.document.write(html);
    win.document.close();
    return win;
  }

  // Champ de recherche avec liste déroulante, partagé par les pop-up « façon saisie manuelle »
  // (demande d'absence, gestion des retards). getItems(texteSaisi) renvoie [{ id, label, sub, warn }] ;
  // opts.extra(texteSaisi) peut ajouter des lignes toujours proposées (ex : « Créer ce client »).
  // onPick(item) est appelé au clic ou sur Entrée ; la liste se ferme, au demandeur de vider le champ.
  function searchDrop(input, drop, getItems, onPick, opts) {
    opts = opts || {};
    var shown = [], hi = 0;
    function norm(str) {
      if (!str) return "";
      return str.toString().trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");
    }
    function paint() {
      if (!shown.length) { drop.innerHTML = '<div class="sm-drop-empty">Aucun résultat</div>'; return; }
      drop.innerHTML = shown.map(function (it, i) {
        return '<div class="sm-opt' + (i === hi ? ' hi' : '') + (it.extra ? ' sm-opt-extra' : '') + '" data-i="' + i + '"><span class="sm-opt-main">' + escapeHtml(it.label) +
          (it.warn ? ' <span class="badge badge-warning">' + escapeHtml(it.warn) + '</span>' : '') + '</span>' +
          (it.sub ? '<span class="sm-opt-sub">' + escapeHtml(it.sub) + '</span>' : '') + '</div>';
      }).join("");
      drop.querySelectorAll("[data-i]").forEach(function (o) {
        // mousedown (et non click) : se déclenche avant le blur du champ, qui fermerait la liste
        o.addEventListener("mousedown", function (e) { e.preventDefault(); choose(Number(o.getAttribute("data-i"))); });
      });
    }
    function refresh() {
      if (input.disabled) return;
      var raw = input.value;
      var terms = norm(raw).split(" ").filter(function (t) { return !!t; });
      shown = getItems(raw).filter(function (it) {
        var hay = norm(it.label + " " + (it.hay || ""));
        return terms.every(function (t) { return hay.indexOf(t) !== -1; });
      });
      if (opts.extra) shown = shown.concat(opts.extra(raw) || []);
      if (hi >= shown.length) hi = 0;
      paint();
      drop.hidden = false;
    }
    function choose(i) {
      var it = shown[i];
      if (!it) return;
      drop.hidden = true;
      onPick(it);
    }
    input.addEventListener("focus", function () { hi = 0; refresh(); });
    input.addEventListener("input", function () { hi = 0; refresh(); });
    input.addEventListener("blur", function () { drop.hidden = true; });
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (drop.hidden) { refresh(); return; }
        if (!shown.length) return;
        hi = (hi + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length;
        paint();
        var cur = drop.querySelector(".sm-opt.hi");
        if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (!drop.hidden) choose(hi);
      } else if (e.key === "Escape" && !drop.hidden) {
        e.stopPropagation();
        drop.hidden = true;
      }
    });
    return { refresh: refresh };
  }

  global.LM = {
    ICONS: ICONS,
    icon: icon,
    initShell: initShell,
    toast: toast,
    escapeHtml: escapeHtml,
    openModal: openModal,
    closeModal: closeModal,
    confirmDialog: confirmDialog,
    printReport: printReport,
    searchDrop: searchDrop,
    prBars: prBars,
    prStack: prStack,
    prColumns: prColumns,
    PR_COL: PR_COL
  };
})(typeof window !== "undefined" ? window : globalThis);


/* ==== js/charts.js ==== */
/*!
 * charts.js - Mini librairie de graphiques SVG, sans dépendance externe.
 * Palette catégorielle validée (voir compétence "dataviz") : ordre fixe, jamais recyclé.
 */
(function (global) {
  "use strict";

  var PALETTE = ["#2a78d6", "#1baf7a", "#eda100", "#008300", "#4a3aa7", "#e34948", "#e87ba4", "#eb6834"];
  var INK_SECONDARY = "#6b7280";
  var INK_MUTED = "#9aa1b1";
  var GRID = "#e3e7f0";
  var BASELINE = "#ccd3e3";

  // Bascule des couleurs d'encre / de grille selon le thème (clair ou sombre).
  function setTheme(dark) {
    INK_SECONDARY = dark ? "#a3abc7" : "#6b7280";
    INK_MUTED = dark ? "#7c85a6" : "#9aa1b1";
    GRID = dark ? "#2a3354" : "#e3e7f0";
    BASELINE = dark ? "#3a4570" : "#ccd3e3";
  }

  function seriesColor(i) { return PALETTE[i % PALETTE.length]; }

  function el(tag, attrs, parent) {
    var e = document.createElementNS("http://www.w3.org/2000/svg", tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(e);
    return e;
  }

  function niceMax(v) {
    if (v <= 0) return 10;
    var pow = Math.pow(10, Math.floor(Math.log10(v)));
    var n = v / pow;
    var step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
    return step * pow;
  }

  function fmtDefault(v) {
    return Math.round(v).toLocaleString("fr-FR");
  }

  function truncateLabel(text, maxChars) {
    text = text || "";
    if (text.length <= maxChars) return text;
    return text.slice(0, Math.max(1, maxChars - 1)) + "…";
  }

  // ------------------------------------------------------------------
  // Tooltip singleton
  // ------------------------------------------------------------------
  var tooltipEl = null;
  function getTooltip() {
    if (!tooltipEl) {
      tooltipEl = document.createElement("div");
      tooltipEl.style.cssText = "position:fixed;pointer-events:none;background:#1c2333;color:#fff;font-size:12px;" +
        "padding:8px 10px;border-radius:8px;box-shadow:0 8px 20px rgba(20,25,45,.25);z-index:500;display:none;" +
        "line-height:1.5;max-width:240px;";
      document.body.appendChild(tooltipEl);
    }
    return tooltipEl;
  }
  function showTooltip(evt, html) {
    var tt = getTooltip();
    tt.innerHTML = html;
    tt.style.display = "block";
    var x = evt.clientX + 14, y = evt.clientY + 14;
    var rect = tt.getBoundingClientRect();
    if (x + rect.width > window.innerWidth - 10) x = evt.clientX - rect.width - 14;
    if (y + rect.height > window.innerHeight - 10) y = evt.clientY - rect.height - 14;
    tt.style.left = x + "px";
    tt.style.top = y + "px";
  }
  function hideTooltip() { if (tooltipEl) tooltipEl.style.display = "none"; }

  function legendHtml(series) {
    if (series.length < 2) return "";
    return '<div class="chart-legend" style="display:flex;flex-wrap:wrap;gap:14px;margin-top:12px;justify-content:center;">' +
      series.map(function (s, i) {
        var color = s.color || seriesColor(i);
        return '<div style="display:flex;align-items:center;gap:6px;font-size:0.78rem;color:' + INK_SECONDARY + ';">' +
          '<span style="width:10px;height:10px;border-radius:3px;background:' + color + ';display:inline-block;"></span>' + LM.escapeHtml(s.name) + '</div>';
      }).join("") + '</div>';
  }

  // ------------------------------------------------------------------
  // Bar chart (mono ou multi-séries groupées)
  // ------------------------------------------------------------------
  function barChart(container, opts) {
    container.innerHTML = "";
    var labels = opts.labels || [];
    var series = opts.series || [];
    var height = opts.height || 280;
    var fmt = opts.yFormat || fmtDefault;
    var w = container.clientWidth || 600;
    var padding = { top: 18, right: 16, bottom: 34, left: 46 };
    var plotW = w - padding.left - padding.right;
    var plotH = height - padding.top - padding.bottom;

    var maxVal = 0;
    series.forEach(function (s) { s.data.forEach(function (v) { if (v > maxVal) maxVal = v; }); });
    var axisMax = niceMax(maxVal || 1);

    var svg = el("svg", { viewBox: "0 0 " + w + " " + height, width: "100%", height: height, style: "overflow:visible;font-family:inherit;" }, container);

    // gridlines + y ticks
    var steps = 4;
    for (var i = 0; i <= steps; i++) {
      var val = (axisMax / steps) * i;
      var y = padding.top + plotH - (val / axisMax) * plotH;
      el("line", { x1: padding.left, x2: w - padding.right, y1: y, y2: y, stroke: GRID, "stroke-width": 1 }, svg);
      var t = el("text", { x: padding.left - 8, y: y + 4, "text-anchor": "end", fill: INK_MUTED, "font-size": 11 }, svg);
      t.textContent = fmt(val);
    }
    el("line", { x1: padding.left, x2: w - padding.right, y1: padding.top + plotH, y2: padding.top + plotH, stroke: BASELINE, "stroke-width": 1 }, svg);

    var groupCount = labels.length;
    var groupW = plotW / groupCount;
    var barGap = 3;
    var barW = Math.min(24, (groupW - barGap * (series.length + 1)) / Math.max(series.length, 1));
    if (barW < 2) barW = 2;

    labels.forEach(function (label, gi) {
      var groupX = padding.left + gi * groupW;
      var totalBarsW = barW * series.length + barGap * (series.length - 1);
      var startX = groupX + (groupW - totalBarsW) / 2;

      series.forEach(function (s, si) {
        var v = s.data[gi] || 0;
        var barH = axisMax > 0 ? (v / axisMax) * plotH : 0;
        var x = startX + si * (barW + barGap);
        var y = padding.top + plotH - barH;
        var color = s.color || seriesColor(si);
        var rect = el("rect", {
          x: x, y: y, width: barW, height: Math.max(barH, 0),
          rx: Math.min(4, barW / 2), ry: Math.min(4, barW / 2),
          fill: color, style: "cursor:pointer;"
        }, svg);
        rect.addEventListener("mousemove", function (evt) {
          showTooltip(evt, "<strong>" + LM.escapeHtml(label) + "</strong><br>" + LM.escapeHtml(s.name) + " : " + fmt(v));
        });
        rect.addEventListener("mouseleave", hideTooltip);
      });

      if (groupCount <= 20 || gi % Math.ceil(groupCount / 20) === 0) {
        var lt = el("text", {
          x: groupX + groupW / 2, y: height - padding.bottom + 18,
          "text-anchor": "middle", fill: INK_MUTED, "font-size": 10.5
        }, svg);
        var maxChars = Math.max(4, Math.floor(groupW / 6.2));
        lt.textContent = truncateLabel(label, maxChars);
        if (label.length > maxChars) {
          var titleEl = document.createElementNS("http://www.w3.org/2000/svg", "title");
          titleEl.textContent = label;
          lt.appendChild(titleEl);
        }
      }
    });

    var legend = document.createElement("div");
    legend.innerHTML = legendHtml(series);
    container.appendChild(legend);
  }

  // ------------------------------------------------------------------
  // Line chart (multi-séries)
  // ------------------------------------------------------------------
  function lineChart(container, opts) {
    container.innerHTML = "";
    var labels = opts.labels || [];
    var series = opts.series || [];
    var height = opts.height || 280;
    var fmt = opts.yFormat || fmtDefault;
    var w = container.clientWidth || 600;
    var padding = { top: 18, right: 20, bottom: 34, left: 46 };
    var plotW = w - padding.left - padding.right;
    var plotH = height - padding.top - padding.bottom;

    var maxVal = 0;
    series.forEach(function (s) { s.data.forEach(function (v) { if (v > maxVal) maxVal = v; }); });
    var axisMax = niceMax(maxVal || 1);

    var svg = el("svg", { viewBox: "0 0 " + w + " " + height, width: "100%", height: height, style: "overflow:visible;font-family:inherit;" }, container);

    var steps = 4;
    for (var i = 0; i <= steps; i++) {
      var val = (axisMax / steps) * i;
      var y = padding.top + plotH - (val / axisMax) * plotH;
      el("line", { x1: padding.left, x2: w - padding.right, y1: y, y2: y, stroke: GRID, "stroke-width": 1 }, svg);
      var t = el("text", { x: padding.left - 8, y: y + 4, "text-anchor": "end", fill: INK_MUTED, "font-size": 11 }, svg);
      t.textContent = fmt(val);
    }
    el("line", { x1: padding.left, x2: w - padding.right, y1: padding.top + plotH, y2: padding.top + plotH, stroke: BASELINE, "stroke-width": 1 }, svg);

    var n = labels.length;
    function xAt(i) { return n <= 1 ? padding.left + plotW / 2 : padding.left + (i / (n - 1)) * plotW; }
    function yAt(v) { return padding.top + plotH - (axisMax > 0 ? (v / axisMax) * plotH : 0); }

    var maxTicks = Math.max(3, Math.floor(plotW / 46));
    var tickEvery = Math.max(1, Math.ceil(n / maxTicks));
    labels.forEach(function (label, i) {
      if (i % tickEvery === 0 || i === n - 1) {
        var lt = el("text", { x: xAt(i), y: height - padding.bottom + 18, "text-anchor": "middle", fill: INK_MUTED, "font-size": 10.5 }, svg);
        lt.textContent = label;
      }
    });

    series.forEach(function (s, si) {
      var color = s.color || seriesColor(si);
      var pts = s.data.map(function (v, i) { return xAt(i) + "," + yAt(v); }).join(" ");

      // aire (wash ~10%)
      if (opts.area !== false) {
        var areaPts = pts + " " + xAt(n - 1) + "," + yAt(0) + " " + xAt(0) + "," + yAt(0);
        el("polygon", { points: areaPts, fill: color, opacity: 0.10 }, svg);
      }

      el("polyline", { points: pts, fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }, svg);

      s.data.forEach(function (v, i) {
        var cx = xAt(i), cy = yAt(v);
        el("circle", { cx: cx, cy: cy, r: 5, fill: "#fff", stroke: color, "stroke-width": 2 }, svg);
        var hit = el("circle", { cx: cx, cy: cy, r: 9, fill: "transparent", style: "cursor:pointer;" }, svg);
        hit.addEventListener("mousemove", function (evt) {
          showTooltip(evt, "<strong>" + LM.escapeHtml(labels[i]) + "</strong><br>" + LM.escapeHtml(s.name) + " : " + fmt(v));
        });
        hit.addEventListener("mouseleave", hideTooltip);
      });
    });

    var legend = document.createElement("div");
    legend.innerHTML = legendHtml(series);
    container.appendChild(legend);
  }

  // ------------------------------------------------------------------
  // Donut chart
  // ------------------------------------------------------------------
  function donutChart(container, opts) {
    container.innerHTML = "";
    var data = (opts.data || []).filter(function (d) { return d.value > 0; });
    var height = opts.height || 240;
    var fmt = opts.valueFormat || fmtDefault;
    var w = container.clientWidth || 300;
    var size = Math.min(w, height);
    var cx = size / 2, cy = size / 2;
    var rOuter = size / 2 - 6;
    var rInner = rOuter * 0.6;

    var total = data.reduce(function (a, d) { return a + d.value; }, 0);

    var wrap = document.createElement("div");
    wrap.style.cssText = "display:flex;gap:22px;align-items:center;flex-wrap:wrap;justify-content:center;";
    container.appendChild(wrap);

    var svg = el("svg", { viewBox: "0 0 " + size + " " + size, width: size, height: size }, wrap);

    if (total === 0) {
      el("circle", { cx: cx, cy: cy, r: rOuter, fill: "none", stroke: GRID, "stroke-width": rOuter - rInner }, svg);
    } else {
      var angle = -Math.PI / 2;
      var gapAngle = 0.014; // ~2px de séparation visuelle entre parts
      data.forEach(function (d, i) {
        var frac = d.value / total;
        var sweep = frac * (Math.PI * 2) - gapAngle;
        if (sweep < 0) sweep = 0;
        var a0 = angle, a1 = angle + sweep;
        var color = d.color || seriesColor(i);
        var path = donutSlicePath(cx, cy, rInner, rOuter, a0, a1);
        var p = el("path", { d: path, fill: color, style: "cursor:pointer;" }, svg);
        p.addEventListener("mousemove", function (evt) {
          showTooltip(evt, "<strong>" + LM.escapeHtml(d.label) + "</strong><br>" + fmt(d.value) + " (" + Math.round(frac * 100) + "%)");
        });
        p.addEventListener("mouseleave", hideTooltip);
        angle += frac * (Math.PI * 2);
      });
    }

    var centerWrap = document.createElement("div");
    centerWrap.style.cssText = "position:relative;";
    var centerText = document.createElement("div");
    centerText.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);text-align:center;pointer-events:none;";
    centerText.innerHTML = '<div style="font-size:1.3rem;font-weight:700;">' + fmt(total) + '</div><div style="font-size:0.7rem;color:' + INK_MUTED + ';">total</div>';
    svg.parentNode.style.position = "relative";
    svg.parentNode.insertBefore(centerText, svg.nextSibling);

    var legend = document.createElement("div");
    legend.style.cssText = "display:flex;flex-direction:column;gap:8px;";
    legend.innerHTML = data.map(function (d, i) {
      var color = d.color || seriesColor(i);
      var pct = total ? Math.round((d.value / total) * 100) : 0;
      return '<div style="display:flex;align-items:center;gap:8px;font-size:0.8rem;">' +
        '<span style="width:10px;height:10px;border-radius:3px;background:' + color + ';display:inline-block;flex-shrink:0;"></span>' +
        '<span style="flex:1;color:' + INK_SECONDARY + ';">' + LM.escapeHtml(d.label) + '</span>' +
        '<strong>' + fmt(d.value) + '</strong>' +
        '<span style="color:' + INK_MUTED + ';font-size:0.72rem;">' + pct + '%</span></div>';
    }).join("");
    wrap.appendChild(legend);
  }

  function donutSlicePath(cx, cy, rInner, rOuter, a0, a1) {
    var x0o = cx + rOuter * Math.cos(a0), y0o = cy + rOuter * Math.sin(a0);
    var x1o = cx + rOuter * Math.cos(a1), y1o = cy + rOuter * Math.sin(a1);
    var x0i = cx + rInner * Math.cos(a1), y0i = cy + rInner * Math.sin(a1);
    var x1i = cx + rInner * Math.cos(a0), y1i = cy + rInner * Math.sin(a0);
    var large = (a1 - a0) > Math.PI ? 1 : 0;
    return [
      "M", x0o, y0o,
      "A", rOuter, rOuter, 0, large, 1, x1o, y1o,
      "L", x0i, y0i,
      "A", rInner, rInner, 0, large, 0, x1i, y1i,
      "Z"
    ].join(" ");
  }

  global.LMCharts = {
    setTheme: setTheme,
    PALETTE: PALETTE,
    seriesColor: seriesColor,
    barChart: barChart,
    lineChart: lineChart,
    donutChart: donutChart
  };
})(typeof window !== "undefined" ? window : globalThis);


/* ==== js/vendor/xlsx-lite.js ==== */
/*!
 * xlsx-lite.js
 * Lecteur .xlsx minimal, 100% autonome (sans dépendance réseau), pour navigateur.
 * Implémente : lecture d'archive ZIP (stocké + Deflate/RFC1951) + parsing XML natif (DOMParser)
 * afin d'extraire la première feuille d'un classeur Excel (.xlsx) sous forme de tableau de lignes.
 *
 * Portée volontairement réduite à l'usage de cette application :
 *  - lit la première feuille du classeur (dans l'ordre déclaré par workbook.xml)
 *  - gère les cellules texte (chaînes partagées / inline / formule), numériques et booléennes
 *  - ne gère pas les feuilles protégées/chiffrées, ni les formats numériques avancés
 *
 * L'algorithme d'inflate est un portage JS de l'algorithme de référence "puff" (domaine public,
 * Mark Adler / zlib), adapté pour ne décompresser que des flux "raw deflate" (sans en-tête zlib/gzip),
 * ce qui correspond au format utilisé à l'intérieur des archives ZIP.
 */
(function (global) {
  "use strict";

  // ---------------------------------------------------------------------
  // 1) INFLATE (RFC 1951) - décompression "raw deflate"
  // ---------------------------------------------------------------------

  var MAXBITS = 15;
  var MAXLCODES = 286;
  var MAXDCODES = 30;
  var MAXCODES = MAXLCODES + MAXDCODES;
  var FIXLCODES = 288;

  var LENS = [ // Table des longueurs (RFC1951 §3.2.5)
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
    35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258
  ];
  var LEXT = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
    3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0
  ];
  var DISTS = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
    257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
    8193, 12289, 16385, 24577
  ];
  var DEXT = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
    7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13
  ];

  function BitStream(data) {
    this.data = data;
    this.bytePos = 0;
    this.bitBuf = 0;
    this.bitCnt = 0;
  }
  BitStream.prototype.bits = function (need) {
    var val = this.bitBuf;
    while (this.bitCnt < need) {
      if (this.bytePos >= this.data.length) {
        throw new Error("xlsx-lite: fin de flux inattendue (inflate)");
      }
      val |= this.data[this.bytePos++] << this.bitCnt;
      this.bitCnt += 8;
    }
    this.bitBuf = val >>> need;
    this.bitCnt -= need;
    return val & ((1 << need) - 1);
  };
  BitStream.prototype.alignByte = function () {
    this.bitBuf = 0;
    this.bitCnt = 0;
  };

  function Huffman() {
    this.count = new Array(MAXBITS + 1).fill(0);
    this.symbol = new Array(MAXCODES).fill(0);
  }

  // construit une table de Huffman canonique à partir des longueurs de code
  function construct(h, lengths, n) {
    var i, len;
    for (len = 0; len <= MAXBITS; len++) h.count[len] = 0;
    for (i = 0; i < n; i++) h.count[lengths[i]]++;
    if (h.count[0] === n) return 0; // aucun code utilisé

    var offs = new Array(MAXBITS + 2).fill(0);
    for (len = 1; len < MAXBITS; len++) offs[len + 1] = offs[len] + h.count[len];

    for (i = 0; i < n; i++) {
      if (lengths[i] !== 0) {
        h.symbol[offs[lengths[i]]++] = i;
      }
    }
    return 0;
  }

  // décode un symbole depuis le flux de bits en utilisant la table de Huffman h
  function decodeSym(strm, h) {
    var code = 0, first = 0, index = 0;
    for (var len = 1; len <= MAXBITS; len++) {
      code |= strm.bits(1);
      var count = h.count[len];
      if (code - count < first) {
        return h.symbol[index + (code - first)];
      }
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error("xlsx-lite: code Huffman invalide");
  }

  function codes(strm, out, lencode, distcode) {
    do {
      var sym = decodeSym(strm, lencode);
      if (sym < 256) {
        out.push(sym);
      } else if (sym === 256) {
        break; // fin de bloc
      } else {
        sym -= 257;
        if (sym >= LENS.length) throw new Error("xlsx-lite: longueur invalide");
        var len = LENS[sym] + strm.bits(LEXT[sym]);
        var symDist = decodeSym(strm, distcode);
        var dist = DISTS[symDist] + strm.bits(DEXT[symDist]);
        var start = out.length - dist;
        for (var k = 0; k < len; k++) out.push(out[start + k]);
      }
    } while (true);
  }

  var FIXED_LCODE = null, FIXED_DCODE = null;
  function buildFixed() {
    if (FIXED_LCODE) return;
    var lengths = new Array(FIXLCODES).fill(0);
    var i = 0;
    for (; i < 144; i++) lengths[i] = 8;
    for (; i < 256; i++) lengths[i] = 9;
    for (; i < 280; i++) lengths[i] = 7;
    for (; i < FIXLCODES; i++) lengths[i] = 8;
    FIXED_LCODE = new Huffman();
    construct(FIXED_LCODE, lengths, FIXLCODES);

    var dlengths = new Array(MAXDCODES).fill(5);
    FIXED_DCODE = new Huffman();
    construct(FIXED_DCODE, dlengths, MAXDCODES);
  }

  function dynamicBlock(strm, out) {
    var order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    var nlen = strm.bits(5) + 257;
    var ndist = strm.bits(5) + 1;
    var ncode = strm.bits(4) + 4;

    var lengths = new Array(MAXCODES).fill(0);
    var i;
    for (i = 0; i < ncode; i++) lengths[order[i]] = strm.bits(3);
    for (; i < 19; i++) lengths[order[i]] = 0;

    var lencodeLen = new Huffman();
    construct(lencodeLen, lengths, 19);

    var lenLengths = new Array(nlen + ndist).fill(0);
    i = 0;
    while (i < nlen + ndist) {
      var sym = decodeSym(strm, lencodeLen);
      if (sym < 16) {
        lenLengths[i++] = sym;
      } else if (sym === 16) {
        var prev = lenLengths[i - 1];
        var rep = strm.bits(2) + 3;
        while (rep--) { lenLengths[i++] = prev; }
      } else if (sym === 17) {
        var rep2 = strm.bits(3) + 3;
        while (rep2--) { lenLengths[i++] = 0; }
      } else {
        var rep3 = strm.bits(7) + 11;
        while (rep3--) { lenLengths[i++] = 0; }
      }
    }

    var lencode = new Huffman();
    construct(lencode, lenLengths.slice(0, nlen), nlen);
    var distcode = new Huffman();
    construct(distcode, lenLengths.slice(nlen), ndist);

    codes(strm, out, lencode, distcode);
  }

  function storedBlock(strm, out) {
    strm.alignByte();
    var d = strm.data;
    var len = d[strm.bytePos] | (d[strm.bytePos + 1] << 8);
    strm.bytePos += 4; // len + ~len (nlen), on ignore la vérification
    for (var i = 0; i < len; i++) out.push(d[strm.bytePos++]);
  }

  // Décompresse un flux "raw deflate" (Uint8Array) et renvoie un Uint8Array
  function inflateRaw(data) {
    buildFixed();
    var strm = new BitStream(data);
    var out = [];
    var final;
    do {
      final = strm.bits(1);
      var type = strm.bits(2);
      if (type === 0) {
        storedBlock(strm, out);
      } else if (type === 1) {
        codes(strm, out, FIXED_LCODE, FIXED_DCODE);
      } else if (type === 2) {
        dynamicBlock(strm, out);
      } else {
        throw new Error("xlsx-lite: type de bloc deflate invalide");
      }
    } while (!final);
    return new Uint8Array(out);
  }

  // ---------------------------------------------------------------------
  // 2) Lecteur d'archive ZIP minimal (entrées stockées ou deflate)
  // ---------------------------------------------------------------------

  function readUint32LE(dv, off) { return dv.getUint32(off, true); }
  function readUint16LE(dv, off) { return dv.getUint16(off, true); }

  function parseZip(buffer) {
    var bytes = new Uint8Array(buffer);
    var dv = new DataView(buffer);
    var len = bytes.length;

    // Recherche de l'End Of Central Directory (signature 0x06054b50) en partant de la fin
    var eocdSig = 0x06054b50;
    var eocdOffset = -1;
    var maxBack = Math.min(len, 65557);
    for (var i = len - 22; i >= len - maxBack && i >= 0; i--) {
      if (readUint32LE(dv, i) === eocdSig) { eocdOffset = i; break; }
    }
    if (eocdOffset < 0) throw new Error("xlsx-lite: fichier .xlsx invalide (EOCD introuvable)");

    var entryCount = readUint16LE(dv, eocdOffset + 10);
    var cdOffset = readUint32LE(dv, eocdOffset + 16);

    var entries = {};
    var pos = cdOffset;
    var cdSig = 0x02014b50;
    for (var e = 0; e < entryCount; e++) {
      if (readUint32LE(dv, pos) !== cdSig) break;
      var method = readUint16LE(dv, pos + 10);
      var compSize = readUint32LE(dv, pos + 20);
      var uncompSize = readUint32LE(dv, pos + 24);
      var nameLen = readUint16LE(dv, pos + 28);
      var extraLen = readUint16LE(dv, pos + 30);
      var commentLen = readUint16LE(dv, pos + 32);
      var localHeaderOffset = readUint32LE(dv, pos + 42);
      var nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen);
      var name = new TextDecoder("utf-8").decode(nameBytes);
      entries[name] = {
        method: method,
        compSize: compSize,
        uncompSize: uncompSize,
        localHeaderOffset: localHeaderOffset
      };
      pos += 46 + nameLen + extraLen + commentLen;
    }

    function getFile(name) {
      var entry = entries[name];
      if (!entry) return null;
      var lp = entry.localHeaderOffset;
      var lSig = readUint32LE(dv, lp);
      if (lSig !== 0x04034b50) throw new Error("xlsx-lite: en-tête local invalide pour " + name);
      var lNameLen = readUint16LE(dv, lp + 26);
      var lExtraLen = readUint16LE(dv, lp + 28);
      var dataStart = lp + 30 + lNameLen + lExtraLen;
      var compData = bytes.subarray(dataStart, dataStart + entry.compSize);
      var raw;
      if (entry.method === 0) {
        raw = compData;
      } else if (entry.method === 8) {
        raw = inflateRaw(compData);
      } else {
        throw new Error("xlsx-lite: méthode de compression non supportée (" + entry.method + ") pour " + name);
      }
      return raw;
    }

    function getText(name) {
      var raw = getFile(name);
      if (!raw) return null;
      return new TextDecoder("utf-8").decode(raw);
    }

    return { entries: entries, getFile: getFile, getText: getText };
  }

  // ---------------------------------------------------------------------
  // 3) Parsing du classeur XLSX -> tableau de lignes
  // ---------------------------------------------------------------------

  function colLetterToIndex(ref) {
    // ref type "A1", "AB12" -> renvoie l'index de colonne (0-based)
    var m = /^([A-Z]+)/.exec(ref);
    if (!m) return 0;
    var letters = m[1];
    var idx = 0;
    for (var i = 0; i < letters.length; i++) {
      idx = idx * 26 + (letters.charCodeAt(i) - 64);
    }
    return idx - 1;
  }

  function parseSharedStrings(xmlText) {
    if (!xmlText) return [];
    var dom = new DOMParser().parseFromString(xmlText, "application/xml");
    var siNodes = dom.getElementsByTagName("si");
    var result = [];
    for (var i = 0; i < siNodes.length; i++) {
      var tNodes = siNodes[i].getElementsByTagName("t");
      var text = "";
      if (tNodes.length) {
        for (var j = 0; j < tNodes.length; j++) text += tNodes[j].textContent;
      }
      result.push(text);
    }
    return result;
  }

  function firstSheetTarget(zip) {
    var wbXml = zip.getText("xl/workbook.xml");
    var relsXml = zip.getText("xl/_rels/workbook.xml.rels");
    if (!wbXml) throw new Error("xlsx-lite: workbook.xml introuvable");

    var dom = new DOMParser().parseFromString(wbXml, "application/xml");
    var sheetNodes = dom.getElementsByTagName("sheet");
    if (!sheetNodes.length) throw new Error("xlsx-lite: aucune feuille trouvée");
    var firstSheet = sheetNodes[0];
    var rId = firstSheet.getAttribute("r:id") || firstSheet.getAttribute("relId");
    var sheetName = firstSheet.getAttribute("name") || "Feuille1";

    var target = null;
    if (relsXml) {
      var relsDom = new DOMParser().parseFromString(relsXml, "application/xml");
      var relNodes = relsDom.getElementsByTagName("Relationship");
      for (var i = 0; i < relNodes.length; i++) {
        if (relNodes[i].getAttribute("Id") === rId) {
          target = relNodes[i].getAttribute("Target");
          break;
        }
      }
    }
    if (!target) target = "worksheets/sheet1.xml";
    target = target.replace(/^\/?/, "").replace(/^xl\//, "");
    return { path: "xl/" + target, name: sheetName };
  }

  function parseSheetXml(xmlText, sharedStrings) {
    var dom = new DOMParser().parseFromString(xmlText, "application/xml");
    var rowNodes = dom.getElementsByTagName("row");
    var rows = [];
    for (var r = 0; r < rowNodes.length; r++) {
      var rowNode = rowNodes[r];
      var cellNodes = rowNode.getElementsByTagName("c");
      var rowArr = [];
      for (var c = 0; c < cellNodes.length; c++) {
        var cellNode = cellNodes[c];
        var ref = cellNode.getAttribute("r") || "";
        var colIdx = ref ? colLetterToIndex(ref) : c;
        var type = cellNode.getAttribute("t");
        var value = null;

        if (type === "inlineStr") {
          var isNode = cellNode.getElementsByTagName("is")[0];
          var tNode = isNode ? isNode.getElementsByTagName("t")[0] : null;
          value = tNode ? tNode.textContent : "";
        } else {
          var vNode = cellNode.getElementsByTagName("v")[0];
          var raw = vNode ? vNode.textContent : "";
          if (type === "s") {
            var idx = parseInt(raw, 10);
            value = sharedStrings[idx] !== undefined ? sharedStrings[idx] : "";
          } else if (type === "str") {
            value = raw;
          } else if (type === "b") {
            value = raw === "1";
          } else if (raw === "") {
            value = null;
          } else {
            var num = parseFloat(raw);
            value = isNaN(num) ? raw : num;
          }
        }
        while (rowArr.length < colIdx) rowArr.push(null);
        rowArr[colIdx] = value;
      }
      rows.push(rowArr);
    }
    return rows;
  }

  // Conversion d'un numéro de série Excel (date) en objet Date JS (UTC).
  // Base = 30/12/1899 : formule standard, correcte pour toutes les dates modernes
  // (le bug historique "1900 bissextile" d'Excel n'affecte que janvier/février 1900).
  function excelSerialToDate(serial) {
    var days = Math.floor(serial);
    var fraction = serial - days;
    var ms = Date.UTC(1899, 11, 30) + days * 86400000 + Math.round(fraction * 86400000);
    return new Date(ms);
  }

  function parseWorkbook(arrayBuffer) {
    var zip = parseZip(arrayBuffer);
    var sharedStrings = parseSharedStrings(zip.getText("xl/sharedStrings.xml"));
    var sheetInfo = firstSheetTarget(zip);
    var sheetXml = zip.getText(sheetInfo.path);
    if (!sheetXml) {
      // repli : essaye worksheets/sheet1.xml directement
      sheetXml = zip.getText("xl/worksheets/sheet1.xml");
    }
    if (!sheetXml) throw new Error("xlsx-lite: feuille introuvable dans le classeur");
    var rows = parseSheetXml(sheetXml, sharedStrings);
    return { sheetName: sheetInfo.name, rows: rows };
  }

  // ------------------------------------------------------------------
  // Écriture d'un classeur .xlsx (sans compression : archive ZIP "stockée"). Chaque feuille :
  // { name, rows: [[...]], widths: [..] } ; la première ligne est l'en-tête (gras, figée,
  // avec filtre). Les nombres restent numériques ; une chaîne "AAAA-MM-JJ" devient une vraie date.
  // ------------------------------------------------------------------
  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = [];
      for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); CRC_TABLE[n] = c >>> 0; }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function utf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(str);
    var u = unescape(encodeURIComponent(str)), out = new Uint8Array(u.length);
    for (var i = 0; i < u.length; i++) out[i] = u.charCodeAt(i);
    return out;
  }
  function zipStore(files) {
    var chunks = [], central = [], offset = 0;
    function u16(v) { return [v & 0xFF, (v >>> 8) & 0xFF]; }
    function u32(v) { return [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF]; }
    files.forEach(function (f) {
      var name = utf8Bytes(f.name), data = f.data, crc = crc32(data);
      var local = [].concat(u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0));
      chunks.push(new Uint8Array(local), name, data);
      central.push({ name: name, crc: crc, size: data.length, offset: offset });
      offset += local.length + name.length + data.length;
    });
    var cdStart = offset, cdSize = 0;
    central.forEach(function (c) {
      var rec = [].concat(u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(c.crc), u32(c.size), u32(c.size), u16(c.name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(c.offset));
      chunks.push(new Uint8Array(rec), c.name);
      cdSize += rec.length + c.name.length;
    });
    chunks.push(new Uint8Array([].concat(u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length), u32(cdSize), u32(cdStart), u16(0))));
    var total = 0; chunks.forEach(function (c) { total += c.length; });
    var out = new Uint8Array(total), pos = 0;
    chunks.forEach(function (c) { out.set(c, pos); pos += c.length; });
    return out;
  }
  function xmlEsc(v) {
    return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function colLetter(i) { var s = ""; i++; while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
  function isoToSerial(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!m) return null;
    return Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000);
  }
  function sheetXml(sheet) {
    var rows = sheet.rows || [], ncols = 0;
    rows.forEach(function (r) { if (r.length > ncols) ncols = r.length; });
    var x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0">' + (rows.length > 1 ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : '') + '</sheetView></sheetViews>';
    if (sheet.widths && sheet.widths.length) {
      x += '<cols>' + sheet.widths.map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join("") + '</cols>';
    }
    x += '<sheetData>';
    rows.forEach(function (r, ri) {
      x += '<row r="' + (ri + 1) + '">';
      r.forEach(function (v, ci) {
        if (v === null || v === undefined || v === "") return;
        var ref = colLetter(ci) + (ri + 1);
        if (ri === 0) { x += '<c r="' + ref + '" t="inlineStr" s="1"><is><t>' + xmlEsc(v) + '</t></is></c>'; return; }
        if (typeof v === "number" && isFinite(v)) { x += '<c r="' + ref + '"><v>' + v + '</v></c>'; return; }
        var ser = typeof v === "string" ? isoToSerial(v) : null;
        if (ser !== null) { x += '<c r="' + ref + '" s="2"><v>' + ser + '</v></c>'; return; }
        x += '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(v) + '</t></is></c>';
      });
      x += '</row>';
    });
    x += '</sheetData>';
    if (rows.length > 1 && ncols) x += '<autoFilter ref="A1:' + colLetter(ncols - 1) + rows.length + '"/>';
    return x + '</worksheet>';
  }
  function buildWorkbook(sheets) {
    var names = sheets.map(function (sh, i) {
      var n = String(sh.name || ("Feuille" + (i + 1))).replace(/[\[\]:*?\/\\]/g, " ").slice(0, 31).trim() || ("Feuille" + (i + 1));
      return n;
    });
    var enc = function (str) { return utf8Bytes(str); };
    var files = [];
    files.push({ name: "[Content_Types].xml", data: enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map(function (_, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join("") + '</Types>') });
    files.push({ name: "_rels/.rels", data: enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') });
    files.push({ name: "xl/workbook.xml", data: enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      names.map(function (n, i) { return '<sheet name="' + xmlEsc(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join("") + '</sheets></workbook>') });
    files.push({ name: "xl/_rels/workbook.xml.rels", data: enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map(function (_, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join("") +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>') });
    files.push({ name: "xl/styles.xml", data: enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8ECF8"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>') });
    sheets.forEach(function (sh, i) { files.push({ name: "xl/worksheets/sheet" + (i + 1) + ".xml", data: enc(sheetXml(sh)) }); });
    return zipStore(files);
  }
  // Construit le classeur et le télécharge. Retourne le nombre d'octets.
  function downloadWorkbook(filename, sheets) {
    var bytes = buildWorkbook(sheets);
    var blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500);
    return bytes.length;
  }

  global.XLSXLite = {
    parseWorkbook: parseWorkbook,
    excelSerialToDate: excelSerialToDate,
    buildWorkbook: buildWorkbook,
    downloadWorkbook: downloadWorkbook,
    _internal: { inflateRaw: inflateRaw, parseZip: parseZip }
  };
})(typeof window !== "undefined" ? window : globalThis);


/* ==== js/app-core.js ==== */
/*!
 * app-core.js - Mini routeur pour l'application une-page (SPA) LivraisonManager.
 * Chaque "page" s'enregistre via App.registerPage(clé, {title, subtitle, render}) ;
 * la navigation se fait par ancre (#/entrepots, #/livreurs, ...) sans rechargement.
 */
(function (global) {
  "use strict";

  var pages = {};
  var firstRun = false;

  function registerPage(key, def) {
    pages[key] = def;
  }

  function currentKey() {
    var hash = (global.location.hash || "").replace(/^#\/?/, "").split("?")[0];
    return pages[hash] ? hash : "dashboard";
  }

  function router() {
    var key = currentKey();
    var def = pages[key];
    if (!def) return; // page pas encore enregistrée (ne devrait pas arriver)
    var content = global.LM.initShell({ active: key, title: def.title, subtitle: def.subtitle });
    if (global.LMTools) global.LMTools.afterShell();
    def.render(content);
    global.scrollTo(0, 0);
  }

  function isFirstRun() { return firstRun; }

  function start() {
    var lastSaveErrorToast = 0;
    global.DB.onSaveError(function () {
      // Limite l'affichage à un message toutes les 10 s si les écritures échouent en rafale.
      if (Date.now() - lastSaveErrorToast < 10000) return;
      lastSaveErrorToast = Date.now();
      global.LM.toast("Enregistrement impossible : le navigateur refuse d'écrire les données. Utilisez « Sauvegarder » (menu de gauche) pour exporter une copie, puis libérez de l'espace disque.", "danger");
    });
    firstRun = global.DB.seedIfEmpty();
    router();
    global.addEventListener("hashchange", router);
  }

  global.App = {
    registerPage: registerPage,
    isFirstRun: isFirstRun,
    start: start,
    // Permet à une page d'en avertir une autre qu'un ticket de réparation doit être ouvert
    // dès son affichage (ex : bouton "Créer un ticket" depuis la fiche d'un véhicule).
    // La page cible lit puis efface immédiatement cette valeur pour ne pas la ré-ouvrir
    // à chaque nouveau rendu.
    pendingTicketRequest: null,
    // Idem pour le Planning : date (iso) sur laquelle ouvrir la grille (ex : depuis le contrôle des
    // imports de la page Analyse). Lue puis effacée par la page Planning.
    pendingPlanningFocus: null,
    // Ouverture directe d'une fiche depuis la recherche globale : { type, id } lu par la page cible
    // via App.takePendingOpen(type), qui l'efface aussitôt pour ne pas rouvrir la fiche à chaque rendu.
    pendingOpen: null,
    takePendingOpen: function (type) {
      var po = global.App.pendingOpen;
      if (po && po.type === type) { global.App.pendingOpen = null; return po.id; }
      return null;
    },
    // Redessine la page courante (changement de thème, ouverture d'une fiche sur la page déjà affichée).
    refresh: router
  };

  document.addEventListener("DOMContentLoaded", function () { global.DB.init(start); });
})(typeof window !== "undefined" ? window : globalThis);


/* ==== js/outils.js ==== */
/*! outils.js - Outils transverses : mode sombre, rappel de sauvegarde, sauvegarde automatique
    dans un fichier JSON lié (File System Access API) et recherche globale (Ctrl + K). */
(function (global) {
  "use strict";

  var THEME_KEY = "lm_theme";
  var SNOOZE_KEY = "lm_backup_snooze";
  var AUTOFILE_LAST_KEY = "lm_autofile_last";
  var BACKUP_WARN_DAYS = 7;

  function lsGet(k) { try { return global.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { global.localStorage.setItem(k, v); } catch (e) { /* silencieux */ } }
  function lsDel(k) { try { global.localStorage.removeItem(k); } catch (e) { /* silencieux */ } }

  // ------------------------------------------------------------------
  // Thème clair / sombre (préférence propre à ce navigateur, hors données métier)
  // ------------------------------------------------------------------
  function currentTheme() { return lsGet(THEME_KEY) === "dark" ? "dark" : "light"; }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    if (global.LMCharts && global.LMCharts.setTheme) global.LMCharts.setTheme(theme === "dark");
  }

  function toggleTheme() {
    var next = currentTheme() === "dark" ? "light" : "dark";
    lsSet(THEME_KEY, next);
    applyTheme(next);
    if (global.App && global.App.refresh) global.App.refresh();
  }

  applyTheme(currentTheme()); // dès le chargement du script : évite un flash de thème clair

  // ------------------------------------------------------------------
  // Dernière sauvegarde (manuelle ou automatique) : âge en jours, ou null si jamais
  // ------------------------------------------------------------------
  function lastBackupTime() {
    var best = 0;
    var manual = global.DB.getLastBackupAt ? global.DB.getLastBackupAt() : null;
    if (manual) { var t1 = new Date(manual).getTime(); if (!isNaN(t1) && t1 > best) best = t1; }
    var auto = lsGet(AUTOFILE_LAST_KEY);
    if (auto) { var t2 = new Date(auto).getTime(); if (!isNaN(t2) && t2 > best) best = t2; }
    return best || null;
  }

  function backupAgeDays() {
    var t = lastBackupTime();
    if (!t) return null;
    return Math.floor((Date.now() - t) / 86400000);
  }

  function ageLabel() {
    var d = backupAgeDays();
    if (d === null) return "jamais";
    if (d === 0) return "aujourd'hui";
    if (d === 1) return "hier";
    return "il y a " + d + " jours";
  }

  // ------------------------------------------------------------------
  // Sauvegarde automatique dans un fichier JSON lié (Chrome / Edge sur ordinateur)
  // ------------------------------------------------------------------
  var AutoFile = (function () {
    var handle = null;
    var state = "none"; // none | ok | permission | error
    var timer = null;
    var writing = false, again = false;
    var IDB_NAME = "lm_tools", STORE = "handles", KEY = "backup";

    function supported() { return typeof global.showSaveFilePicker === "function" && typeof global.showOpenFilePicker === "function"; }

    function idb(mode, fn, done) {
      try {
        var req = global.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = function () { req.result.createObjectStore(STORE); };
        req.onerror = function () { done(req.error); };
        req.onsuccess = function () {
          var db = req.result;
          try {
            var tx = db.transaction(STORE, mode);
            var r = fn(tx.objectStore(STORE));
            tx.oncomplete = function () { db.close(); done(null, r && r.result); };
            tx.onerror = function () { db.close(); done(tx.error); };
          } catch (e) { db.close(); done(e); }
        };
      } catch (e2) { done(e2); }
    }

    function persistHandle(h) { idb("readwrite", function (s) { return h ? s.put(h, KEY) : s["delete"](KEY); }, function () { /* silencieux : poignée non clonable (navigateurs de test) */ }); }

    function notify() { if (global.LMTools && global.LMTools.refreshStatus) global.LMTools.refreshStatus(); }

    function permissionOf(h, ask, cb) {
      if (!h || !h.queryPermission) { cb("granted"); return; }
      var opts = { mode: "readwrite" };
      h.queryPermission(opts).then(function (p) {
        if (p === "granted" || !ask) { cb(p); return; }
        h.requestPermission(opts).then(cb, function () { cb("denied"); });
      }, function () { cb("denied"); });
    }

    function init() {
      if (!supported()) return;
      idb("readonly", function (s) { return s.get(KEY); }, function (err, h) {
        if (err || !h) return;
        handle = h;
        permissionOf(h, false, function (p) {
          state = p === "granted" ? "ok" : "permission";
          notify();
        });
      });
    }

    function writeNow() {
      if (!handle || state !== "ok") return;
      if (writing) { again = true; return; }
      writing = true;
      var json = global.DB.getBackupJson();
      handle.createWritable().then(function (w) {
        return w.write(json).then(function () { return w.close(); });
      }).then(function () {
        writing = false;
        lsSet(AUTOFILE_LAST_KEY, new Date().toISOString());
        notify();
        if (again) { again = false; schedule(); }
      }, function () {
        writing = false;
        state = "permission";
        notify();
      });
    }

    function schedule() {
      if (!handle || state !== "ok") return;
      if (timer) global.clearTimeout(timer);
      timer = global.setTimeout(writeNow, 1500);
    }

    function setHandle(h, cb) {
      handle = h; state = "ok";
      persistHandle(h);
      writeNow();
      notify();
      if (cb) cb();
    }

    var FILE_TYPES = [{ description: "Données LivraisonManager (JSON)", accept: { "application/json": [".json"] } }];

    function linkNew() {
      global.showSaveFilePicker({ suggestedName: "livraison-manager-donnees.json", types: FILE_TYPES }).then(function (h) {
        permissionOf(h, true, function (p) {
          if (p !== "granted") { global.LM.toast("Autorisation refusée : le fichier n'a pas pu être lié.", "danger"); return; }
          setHandle(h, function () { global.LM.closeModal(); global.LM.toast("Fichier lié : vos données y seront enregistrées automatiquement.", "success"); });
        });
      }, function () { /* sélecteur fermé */ });
    }

    function linkExisting() {
      global.showOpenFilePicker({ types: FILE_TYPES, multiple: false }).then(function (arr) {
        var h = arr[0];
        permissionOf(h, true, function (p) {
          if (p !== "granted") { global.LM.toast("Autorisation refusée : le fichier n'a pas pu être lié.", "danger"); return; }
          h.getFile().then(function (f) { return f.text(); }).then(function (text) {
            if (!text || !text.trim()) { setHandle(h, function () { global.LM.closeModal(); global.LM.toast("Fichier lié et initialisé avec vos données actuelles.", "success"); }); return; }
            var parsed;
            try { parsed = JSON.parse(text); } catch (e) { global.LM.toast("Ce fichier n'est pas une sauvegarde LivraisonManager valide.", "danger"); return; }
            global.LM.confirmDialog(
              "Ce fichier contient déjà des données. Les <strong>charger</strong> remplacera toutes les données actuelles de ce navigateur, puis le fichier restera lié pour les prochaines sauvegardes automatiques. Continuer ?",
              function () {
                global.DB.importBackupObject(parsed);
                persistHandle(h);
                lsSet(AUTOFILE_LAST_KEY, new Date().toISOString());
                global.LM.toast("Données chargées depuis le fichier. Rechargement…", "success");
                global.setTimeout(function () { global.location.reload(); }, 900);
              }
            );
          }, function () { global.LM.toast("Lecture du fichier impossible.", "danger"); });
        });
      }, function () { /* sélecteur fermé */ });
    }

    function reactivate() {
      if (!handle) return;
      permissionOf(handle, true, function (p) {
        if (p === "granted") { state = "ok"; writeNow(); global.LM.toast("Sauvegarde automatique réactivée.", "success"); }
        else global.LM.toast("Autorisation refusée.", "danger");
        notify();
      });
    }

    function unlink() {
      handle = null; state = "none";
      persistHandle(null);
      notify();
    }

    global.DB.onSave(schedule);

    return {
      supported: supported, init: init, linkNew: linkNew, linkExisting: linkExisting, reactivate: reactivate, unlink: unlink,
      state: function () { return state; },
      name: function () { return handle && handle.name ? handle.name : ""; },
      active: function () { return state === "ok"; },
      linked: function () { return !!handle; },
      // Réservé aux tests (poignée simulée) : même chemin que la liaison réelle.
      _setHandleForTest: function (h) { setHandle(h); }
    };
  })();

  function openLinkModal() {
    if (!AutoFile.supported()) {
      global.LM.openModal({
        title: "Sauvegarde automatique dans un fichier",
        bodyHtml: '<p>Ce navigateur ne permet pas de lier un fichier. Utilisez <strong>Google Chrome</strong> ou <strong>Microsoft Edge</strong> sur ordinateur pour activer la sauvegarde automatique.</p><p class="text-sm text-faint">En attendant, le bouton « Sauvegarder » de la barre latérale télécharge un fichier JSON, que vous pouvez restaurer avec « Restaurer ».</p>',
        footerHtml: '<button class="btn btn-secondary" id="lkClose">Fermer</button>',
        onMount: function (m) { m.querySelector("#lkClose").addEventListener("click", global.LM.closeModal); }
      });
      return;
    }
    global.LM.openModal({
      title: "Sauvegarde automatique dans un fichier",
      bodyHtml:
        '<p>Choisissez un fichier <code>.json</code>, par exemple dans le dossier <strong>Sauvegardes</strong> : l\'application y enregistrera vos données à chaque modification, sans rien télécharger.</p>' +
        '<div class="lk-choices">' +
          '<button type="button" class="lk-choice" id="lkNew"><strong>Créer ou choisir l\'emplacement du fichier</strong><span>Première utilisation : vos données actuelles y seront écrites.</span></button>' +
          '<button type="button" class="lk-choice" id="lkOpen"><strong>Ouvrir un fichier existant</strong><span>Nouveau navigateur ou nouvel ordinateur : charge les données du fichier.</span></button>' +
        '</div>' +
        '<p class="hint">Le navigateur peut redemander l\'autorisation à chaque nouvelle session : un simple clic sur « Réactiver » suffit. Gardez aussi une sauvegarde manuelle de temps en temps.</p>',
      footerHtml: '<button class="btn btn-secondary" id="lkClose">Fermer</button>',
      onMount: function (m) {
        m.querySelector("#lkClose").addEventListener("click", global.LM.closeModal);
        m.querySelector("#lkNew").addEventListener("click", AutoFile.linkNew);
        m.querySelector("#lkOpen").addEventListener("click", AutoFile.linkExisting);
      }
    });
  }

  // ------------------------------------------------------------------
  // Bandeau de rappel + statut dans la barre latérale + boutons d'outils
  // ------------------------------------------------------------------
  function hasData() {
    return global.DB.list("livreurs").length > 0 || global.DB.list("livraisons").length > 0 || global.DB.list("clients").length > 0;
  }

  function snoozed() {
    var v = Number(lsGet(SNOOZE_KEY) || 0);
    return v && Date.now() < v;
  }

  function renderBanner() {
    var box = document.getElementById("backupBanner");
    if (!box) return;
    var st = AutoFile.state();
    var html = "";
    if (AutoFile.linked() && st === "permission") {
      html = '<div class="backup-banner backup-banner-warn">' + global.LM.icon("alert") +
        '<span><strong>Sauvegarde automatique en pause</strong> : le navigateur demande de confirmer l\'accès au fichier « ' + global.LM.escapeHtml(AutoFile.name()) + ' ».</span>' +
        '<button class="btn btn-primary btn-sm" id="bbReactivate">Réactiver</button></div>';
    } else if (!AutoFile.active() && hasData() && !snoozed()) {
      var age = backupAgeDays();
      if (age === null || age >= BACKUP_WARN_DAYS) {
        html = '<div class="backup-banner backup-banner-warn">' + global.LM.icon("download") +
          '<span><strong>Pensez à sauvegarder vos données</strong> : dernière sauvegarde ' + ageLabel() + '. Elles ne sont stockées que dans ce navigateur.</span>' +
          '<button class="btn btn-primary btn-sm" id="bbNow">Sauvegarder maintenant</button>' +
          (AutoFile.supported() ? '<button class="btn btn-secondary btn-sm" id="bbLink">Sauvegarde automatique</button>' : '') +
          '<button class="btn btn-ghost btn-sm" id="bbLater">Plus tard</button></div>';
      }
    }
    box.innerHTML = html;
    var b;
    if ((b = document.getElementById("bbNow"))) b.addEventListener("click", function () { global.DB.exportBackup(); global.LM.toast("Sauvegarde téléchargée.", "success"); refreshStatus(); });
    if ((b = document.getElementById("bbLink"))) b.addEventListener("click", openLinkModal);
    if ((b = document.getElementById("bbReactivate"))) b.addEventListener("click", AutoFile.reactivate);
    if ((b = document.getElementById("bbLater"))) b.addEventListener("click", function () { lsSet(SNOOZE_KEY, String(Date.now() + 86400000)); renderBanner(); });
  }

  function renderStatus() {
    var el = document.getElementById("backupStatus");
    if (!el) return;
    var line;
    if (AutoFile.linked()) {
      line = AutoFile.state() === "ok" ?
        '<span class="bs-dot bs-ok"></span>Auto : ' + global.LM.escapeHtml(AutoFile.name()) :
        '<span class="bs-dot bs-warn"></span>Auto en pause : ' + global.LM.escapeHtml(AutoFile.name());
    } else {
      var d = backupAgeDays();
      line = '<span class="bs-dot ' + (d === null || d >= BACKUP_WARN_DAYS ? "bs-warn" : "bs-ok") + '"></span>Dernière sauvegarde : ' + ageLabel();
    }
    el.innerHTML = line;
  }

  function renderTools() {
    var el = document.getElementById("sidebarTools");
    if (!el) return;
    var dark = currentTheme() === "dark";
    el.innerHTML =
      '<button class="btn btn-ghost btn-sm" id="btnTheme" style="color:#b7bede;" title="Basculer entre le mode clair et le mode sombre">' + global.LM.icon(dark ? "sun" : "moon") + (dark ? " Mode clair" : " Mode sombre") + '</button>' +
      '<button class="btn btn-ghost btn-sm" id="btnAutoFile" style="color:#b7bede;" title="Enregistrer automatiquement les données dans un fichier JSON">' + global.LM.icon("link") + (AutoFile.linked() ? " Fichier lié" : " Lier un fichier") + '</button>';
    document.getElementById("btnTheme").addEventListener("click", toggleTheme);
    document.getElementById("btnAutoFile").addEventListener("click", function () {
      if (AutoFile.linked()) openLinkedModal(); else openLinkModal();
    });
    if (installPrompt) {
      var ib = document.createElement("button");
      ib.className = "btn btn-ghost btn-sm"; ib.id = "btnInstallApp"; ib.style.color = "#b7bede";
      ib.title = "Installer LivraisonManager comme une application (fonctionne aussi hors ligne)";
      ib.innerHTML = global.LM.icon("download") + " Installer l'application";
      ib.addEventListener("click", function () {
        var ev = installPrompt; installPrompt = null;
        ev.prompt();
        if (ev.userChoice) ev.userChoice.then(function () { renderTools(); });
      });
      el.appendChild(ib);
    }
  }

  // ------------------------------------------------------------------
  // Application installable (PWA) : service worker pour le mode hors ligne + bouton d'installation
  // quand le navigateur le propose. Sans effet en ouverture directe du fichier (file://).
  // ------------------------------------------------------------------
  var installPrompt = null;
  if (typeof window !== "undefined") {
    window.addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault();
      installPrompt = e;
      try { renderTools(); } catch (err) { /* menu pas encore affiché : il lira installPrompt à l'ouverture */ }
    });
    window.addEventListener("appinstalled", function () {
      installPrompt = null;
      try { renderTools(); global.LM.toast("Application installée.", "success"); } catch (err) { /* ignore */ }
    });
    if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
      window.addEventListener("load", function () { navigator.serviceWorker.register("sw.js").catch(function () { /* hors ligne ou fichier absent : sans conséquence */ }); });
    }
  }

  function openLinkedModal() {
    global.LM.openModal({
      title: "Fichier de sauvegarde lié",
      bodyHtml:
        '<p>Fichier : <strong>' + global.LM.escapeHtml(AutoFile.name()) + '</strong><br>État : ' + (AutoFile.state() === "ok" ? "actif — enregistrement automatique à chaque modification." : "en pause — réactivation nécessaire.") + '</p>' +
        '<p class="text-sm text-faint">Dernière sauvegarde : ' + ageLabel() + '.</p>',
      footerHtml:
        '<button class="btn btn-secondary" id="lkClose">Fermer</button>' +
        '<button class="btn btn-danger" id="lkUnlink">Délier le fichier</button>' +
        (AutoFile.state() !== "ok" ? '<button class="btn btn-primary" id="lkReact">Réactiver</button>' : ''),
      onMount: function (m) {
        m.querySelector("#lkClose").addEventListener("click", global.LM.closeModal);
        m.querySelector("#lkUnlink").addEventListener("click", function () { AutoFile.unlink(); global.LM.closeModal(); global.LM.toast("Fichier délié.", "success"); });
        var r = m.querySelector("#lkReact");
        if (r) r.addEventListener("click", function () { AutoFile.reactivate(); global.LM.closeModal(); });
      }
    });
  }

  function refreshStatus() { renderStatus(); renderTools(); renderBanner(); }

  // ------------------------------------------------------------------
  // Recherche globale (Ctrl + K)
  // ------------------------------------------------------------------
  var GS_TYPES = {
    livreur: { label: "Livreurs", page: "livreurs", icon: "livreur" },
    client: { label: "Clients", page: "clients", icon: "clients" },
    vehicule: { label: "Véhicules", page: "materiel", icon: "truck" },
    materiel: { label: "Matériel", page: "materiel", icon: "box" },
    ticket: { label: "Tickets de réparation", page: "reparations", icon: "wrench" },
    entrepot: { label: "Entrepôts", page: "entrepots", icon: "entrepot" }
  };
  var GS_ORDER = ["livreur", "client", "vehicule", "materiel", "ticket", "entrepot"];

  function buildIndex() {
    var DB = global.DB, items = [];
    function add(type, id, title, sub, hay) { items.push({ type: type, id: id, title: title || "", sub: sub || "", hay: DB.normalizeStr([title, sub, hay].join(" ")) }); }
    DB.list("livreurs").forEach(function (l) { add("livreur", l.id, DB.livreurNomComplet(l), [l.telephone, l.zone].filter(Boolean).join(" · "), (l.email || "") + " " + (Array.isArray(l.tags) ? l.tags.join(" ") : "")); });
    DB.list("clients").forEach(function (c) { add("client", c.id, c.nom, [c.adresse, c.ville].filter(Boolean).join(", ") + (c.telephone ? " · " + c.telephone : ""), (c.contact || "") + " " + (c.email || "") + " " + (c.codePostal || "")); });
    DB.list("vehicules").forEach(function (v) { add("vehicule", v.id, v.plaque, [DB.listeLabel("typesVehicule", v.type), DB.entrepotNom(v.entrepotId)].filter(Boolean).join(" · "), v.notes || ""); });
    DB.list("materiels").forEach(function (m) { add("materiel", m.id, m.nom, [DB.listeLabel("categoriesMateriel", m.categorie), DB.entrepotNom(m.entrepotId)].filter(Boolean).join(" · "), m.notes || ""); });
    DB.list("ticketsReparation").forEach(function (t) {
      var ref = t.ticketNumber ? DB.fmtTicketRef(t.ticketNumber) : "";
      add("ticket", t.id, (ref ? ref + " — " : "") + (t.titre || ""), t.materielLabel || "", (t.description || "") + " " + (t.reparateur || ""));
    });
    DB.list("entrepots").forEach(function (e) { add("entrepot", e.id, e.nom, [e.adresse, e.ville].filter(Boolean).join(", "), ""); });
    return items;
  }

  function searchItems(query) {
    var q = global.DB.normalizeStr(query || "");
    if (!q) return [];
    var tokens = q.split(/\s+/).filter(Boolean);
    var out = buildIndex().filter(function (it) {
      return tokens.every(function (t) { return it.hay.indexOf(t) !== -1; });
    });
    out.forEach(function (it) {
      var nt = global.DB.normalizeStr(it.title);
      it.score = nt.indexOf(q) === 0 ? 0 : (nt.indexOf(q) > 0 ? 1 : 2);
    });
    out.sort(function (a, b) {
      if (a.score !== b.score) return a.score - b.score;
      return GS_ORDER.indexOf(a.type) - GS_ORDER.indexOf(b.type);
    });
    var perType = {};
    return out.filter(function (it) { perType[it.type] = (perType[it.type] || 0) + 1; return perType[it.type] <= 8; });
  }

  function goTo(item) {
    var def = GS_TYPES[item.type];
    global.App.pendingOpen = { type: item.type, id: item.id };
    var target = "#/" + def.page;
    closeSearch();
    if (global.location.hash === target) global.App.refresh(); else global.location.hash = target;
  }

  function closeSearch() {
    var o = document.getElementById("gsOverlay");
    if (o) o.remove();
  }

  function openSearch() {
    closeSearch();
    var overlay = document.createElement("div");
    overlay.className = "gs-overlay";
    overlay.id = "gsOverlay";
    overlay.innerHTML =
      '<div class="gs-box" role="dialog" aria-label="Recherche globale">' +
        '<div class="gs-input-row">' + global.LM.icon("search") + '<input type="search" id="gsInput" placeholder="Rechercher un livreur, un client, un véhicule, un ticket…" autocomplete="off" /><kbd>Échap</kbd></div>' +
        '<div class="gs-results" id="gsResults"></div>' +
        '<div class="gs-foot"><span><kbd>↑</kbd><kbd>↓</kbd> naviguer</span><span><kbd>Entrée</kbd> ouvrir</span><span><kbd>Échap</kbd> fermer</span></div>' +
      '</div>';
    document.body.appendChild(overlay);
    var input = document.getElementById("gsInput");
    var resultsEl = document.getElementById("gsResults");
    var current = [], active = 0;

    function paint() {
      if (!input.value.trim()) {
        resultsEl.innerHTML = '<div class="gs-empty">Tapez un nom, un numéro de téléphone, une plaque, une référence de ticket (TCK-0007)…</div>';
        return;
      }
      if (!current.length) { resultsEl.innerHTML = '<div class="gs-empty">Aucun résultat pour « ' + global.LM.escapeHtml(input.value.trim()) + ' ».</div>'; return; }
      var html = "", lastType = null;
      current.forEach(function (it, i) {
        if (it.type !== lastType) { html += '<div class="gs-group">' + GS_TYPES[it.type].label + '</div>'; lastType = it.type; }
        html += '<button type="button" class="gs-item' + (i === active ? " active" : "") + '" data-gsi="' + i + '">' +
          '<span class="gs-item-icon">' + global.LM.icon(GS_TYPES[it.type].icon) + '</span>' +
          '<span class="gs-item-body"><strong>' + global.LM.escapeHtml(it.title) + '</strong><span>' + global.LM.escapeHtml(it.sub || "—") + '</span></span></button>';
      });
      resultsEl.innerHTML = html;
      resultsEl.querySelectorAll("[data-gsi]").forEach(function (b) {
        b.addEventListener("mousedown", function (e) { e.preventDefault(); goTo(current[Number(b.getAttribute("data-gsi"))]); });
      });
      var act = resultsEl.querySelector(".gs-item.active");
      if (act && act.scrollIntoView) act.scrollIntoView({ block: "nearest" });
    }

    input.addEventListener("input", function () { current = searchItems(input.value); active = 0; paint(); });
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { e.preventDefault(); if (current.length) { active = (active + 1) % current.length; paint(); } }
      else if (e.key === "ArrowUp") { e.preventDefault(); if (current.length) { active = (active - 1 + current.length) % current.length; paint(); } }
      else if (e.key === "Enter") { e.preventDefault(); if (current[active]) goTo(current[active]); }
      else if (e.key === "Escape") { e.preventDefault(); closeSearch(); }
    });
    overlay.addEventListener("mousedown", function (e) { if (e.target === overlay) closeSearch(); });
    paint();
    input.focus();
  }

  document.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
      e.preventDefault();
      if (document.getElementById("appShell")) openSearch();
    }
  });

  // Appelé par le routeur après chaque (re)construction de la coquille de l'application.
  function afterShell() {
    var ts = document.getElementById("topbarSearch");
    if (ts) {
      ts.innerHTML = '<button type="button" class="gs-trigger" id="btnGlobalSearch" title="Recherche globale (Ctrl + K)">' + global.LM.icon("search") + '<span>Rechercher…</span><kbd>Ctrl K</kbd></button>';
      document.getElementById("btnGlobalSearch").addEventListener("click", openSearch);
    }
    refreshStatus();
  }

  global.LMTools = {
    afterShell: afterShell,
    refreshStatus: refreshStatus,
    openSearch: openSearch,
    searchItems: searchItems,
    toggleTheme: toggleTheme,
    currentTheme: currentTheme,
    backupAgeDays: backupAgeDays,
    AutoFile: AutoFile
  };

  AutoFile.init();
})(typeof window !== "undefined" ? window : globalThis);

/* ==== js/dashboard.js ==== */
/*! dashboard.js - Tableau de bord d'accueil */
(function () {
  "use strict";

  App.registerPage("dashboard", {
    title: "Tableau de bord",
    subtitle: "Vue d'ensemble de l'activité",
    render: function (content) { render(content, App.isFirstRun()); }
  });

  var QUICK_LINKS = [
    { href: "#/entrepots", icon: "entrepot", title: "Entrepôts", desc: "Sites logistiques, capacités et responsables" },
    { href: "#/livreurs", icon: "livreur", title: "Livreurs", desc: "Équipe, affectations et statuts" },
    { href: "#/planning", icon: "calendar", title: "Planning", desc: "Planning hebdomadaire, absences et demandes" },
    { href: "#/performance", icon: "trend", title: "Performance livreurs", desc: "Fiche d'activité, primes et matériel par livreur" },
    { href: "#/materiel", icon: "materiel", title: "Matériel", desc: "Véhicules, bacs et équipements" },
    { href: "#/reparations", icon: "wrench", title: "Réparations", desc: "Tickets de réparation et suivi des pannes" },
    { href: "#/analyse", icon: "analyse", title: "Analyse", desc: "Statistiques et import de données Excel" },
    { href: "#/retards", icon: "retard", title: "Retards", desc: "Suivi des retards de livraison et clients concernés" },
    { href: "#/clients", icon: "clients", title: "Clients", desc: "Annuaire des clients livrés et analyse de la liste" },
    { href: "#/zones", icon: "zones", title: "Zones géographiques", desc: "Carte et rayons de couverture" },
    { href: "#/primes", icon: "primes", title: "Primes", desc: "Barème et calcul par livreur" },
    { href: "#/annexes", icon: "tag", title: "Annexes", desc: "Listes de référence personnalisables" },
    { href: "#/historique", icon: "historique", title: "Historique", desc: "Journal des actions effectuées dans l'application" }
  ];

  // Période de comparaison des indicateurs clés (7 ou 30 jours) : la période courante est
  // comparée à la période de même durée qui la précède immédiatement.
  var periodDays = 30;

  function periodStats(startIso, endIso) {
    var byId = {};
    var rows = DB.list("livraisons").filter(function (r) { return r.date >= startIso && r.date <= endIso; });
    rows.forEach(function (r) { byId[r.id] = true; });
    var nbRetards = DB.list("retards").filter(function (r) { return byId[r.livraisonId]; }).length;
    function sum(f) { return rows.reduce(function (a, r) { return a + (Number(r[f]) || 0); }, 0); }
    return { livraisons: sum("nbLivraisons"), bacs: sum("nbBacs"), km: sum("km"), retards: nbRetards };
  }

  function deltaHtml(cur, prev, badWhenUp, labelPrev) {
    if (!prev && !cur) return '<div class="kpi-delta kpi-delta-flat">— ' + labelPrev + '</div>';
    if (!prev) return '<div class="kpi-delta kpi-delta-flat">nouveau ' + labelPrev + '</div>';
    var pct = Math.round(((cur - prev) / prev) * 100);
    if (pct === 0) return '<div class="kpi-delta kpi-delta-flat">= stable ' + labelPrev + '</div>';
    var up = pct > 0;
    var good = badWhenUp ? !up : up;
    return '<div class="kpi-delta ' + (good ? "kpi-delta-good" : "kpi-delta-bad") + '">' + (up ? "▲ +" : "▼ ") + pct + ' % ' + labelPrev + '</div>';
  }

  // Bloc « À faire aujourd'hui » : ce qui demande une action, chaque ligne menant à la bonne page.
  function todoItems() {
    var items = [];
    var today = DB.todayISO();
    function add(level, text, href) { items.push({ level: level, text: text, href: href }); }

    var ech = DB.toutesEcheancesLivreurs(30);
    var echu = ech.filter(function (e) { return e.etat === "expire"; }).length;
    if (echu) add("danger", echu + " document(s) / contrat(s) de livreur échu(s)", "#/livreurs");
    if (ech.length - echu) add("warning", (ech.length - echu) + " échéance(s) de livreur dans les 30 jours (permis, visite médicale, contrat)", "#/livreurs");

    var cg = DB.congesDepasses();
    if (cg.length) add("warning", cg.length + " dépassement(s) de solde de congés (CP / RTT)", "#/livreurs");

    var tickets = DB.list("ticketsReparation").filter(function (t) { return t.statut === "nouveau" || t.statut === "en_cours"; });
    var late = tickets.filter(function (t) { return t.dateEcheance && t.dateEcheance < today; }).length;
    if (late) add("danger", late + " ticket(s) de réparation en retard d'échéance", "#/reparations");
    var immo = tickets.filter(function (t) { return t.immobilise; }).length;
    if (immo) add("danger", immo + " ticket(s) immobilisant(s) en cours", "#/reparations");

    var soon = new Date(); soon.setDate(soon.getDate() + 7); var soonIso = soon.toISOString().slice(0, 10);
    var entDate = DB.list("vehicules").filter(function (v) { return v.prochainEntretien && v.prochainEntretien <= soonIso; }).length;
    var entKm = DB.list("vehicules").filter(function (v) { var e = DB.vehiculeEntretienKm(v); return e && e.etat !== "ok"; }).length;
    if (entDate) add("warning", entDate + " véhicule(s) dont l'entretien est dépassé ou prévu d'ici 7 jours", "#/materiel");
    if (entKm) add("warning", entKm + " véhicule(s) proche(s) ou au-delà de l'entretien kilométrique", "#/materiel");

    DB.planningSousEffectif(today).forEach(function (x) {
      add("danger", "Sous-effectif aujourd'hui à " + x.nom + " : " + x.present + " présent(s) pour " + x.min + " minimum", "#/planning");
    });
    var actifs = DB.list("livreurs").filter(function (l) { return l.statut === "actif" && DB.livreurEmbaucheLe(l, today); });
    var planned = DB.list("planningEntrees").filter(function (e) { return e.date === today; });
    var dow = new Date(today + "T12:00:00").getDay();
    if (actifs.length && !planned.length && (dow !== 0 || DB.getPlanningReglages().dimancheTravaille)) add("warning", "Le planning d'aujourd'hui n'est pas rempli", "#/planning");

    var livs = DB.list("livraisons");
    if (livs.length) {
      var last = livs.reduce(function (m, r) { return r.date > m ? r.date : m; }, "");
      var gap = DB.daysBetweenIso(last, today);
      if (gap > 2) add("info", "Dernière livraison importée : " + DB.fmtDate(last) + " (il y a " + gap + " jours)", "#/analyse");
    }
    // Dernier motif de retard renseigné : l'entrée de journal la plus récente (à égalité, la dernière
    // enregistrée) dont au moins un client en retard a une justification, avec la date, le livreur,
    // l'entrepôt et le ou les motifs saisis.
    var lastRet = null;
    DB.list("retards").forEach(function (r) {
      var lv = DB.get("livraisons", r.livraisonId);
      if (!lv || r.aucunRetard) return;
      var keys = [];
      (r.clients || []).forEach(function (c) { (c.justifications || []).forEach(function (k) { if (keys.indexOf(k) === -1) keys.push(k); }); });
      if (!keys.length) return;
      if (!lastRet || lv.date > lastRet.liv.date || (lv.date === lastRet.liv.date && (r.createdAt || "") > (lastRet.r.createdAt || ""))) lastRet = { r: r, liv: lv, keys: keys };
    });
    if (lastRet) {
      var lrv = lastRet.liv;
      var lrEnt = lrv.entrepotId ? (DB.entrepotNom(lrv.entrepotId) || lrv.entrepotNom || "Entrepôt inconnu") : (lrv.entrepotNom || "Entrepôt non renseigné");
      var lrLiv = lrv.livreurId ? (DB.livreurNom(lrv.livreurId) || lrv.livreurNom || "Livreur inconnu") : (lrv.livreurNom || "Livreur non renseigné");
      var lrMotifs = lastRet.keys.map(function (k) { return DB.listeLabel("motifsRetard", k) || "Justificatif supprimé"; }).join(", ");
      add(DB.daysBetweenIso(lrv.date, today) <= 7 ? "warning" : "info", "Dernier motif de retard renseigné : " + DB.fmtDate(lrv.date) + " — " + lrLiv + " — " + lrEnt + " (" + lrMotifs + ")", "#/retards");
    }
    var age = window.LMTools && LMTools.backupAgeDays ? LMTools.backupAgeDays() : null;
    if (age === null || age > 7) add("info", age === null ? "Aucune sauvegarde de vos données n'a encore été faite" : "Dernière sauvegarde il y a " + age + " jours", "#/dashboard\" data-todo-backup=\"1");
    return items;
  }

  function render(content, firstRun) {
    var entrepots = DB.list("entrepots");
    var livreurs = DB.list("livreurs");
    var vehicules = DB.list("vehicules");

    // La période se termine à la dernière journée de données importées (au plus aujourd'hui) pour
    // ne pas fausser la comparaison quand l'import accuse un retard de quelques jours.
    var todayIso = DB.todayISO();
    var lastData = DB.list("livraisons").reduce(function (m, r) { return r.date > m ? r.date : m; }, "");
    var endIso = (lastData && lastData < todayIso) ? lastData : todayIso;
    var startIso = DB.isoAddDays(endIso, -(periodDays - 1));
    var pEndIso = DB.isoAddDays(startIso, -1), pStartIso = DB.isoAddDays(pEndIso, -(periodDays - 1));
    var cur = periodStats(startIso, endIso);
    var prev = periodStats(pStartIso, pEndIso);
    var lblPrev = 'vs ' + periodDays + ' j précédents';
    var nbLivraisons = cur.livraisons;
    var nbBacs = cur.bacs;
    var actifs = livreurs.filter(function (l) { return l.statut === "actif"; }).length;
    var nbTicketsOuverts = DB.list("ticketsReparation").filter(function (t) { return t.statut === "nouveau" || t.statut === "en_cours"; }).length;
    var todos = todoItems();

    var soon = new Date(); soon.setDate(soon.getDate() + 14);
    var alerts = [];
    vehicules.forEach(function (v) {
      if (v.statut === "hors_service") alerts.push({ type: "danger", text: "Véhicule " + v.plaque + " hors service." });
      else if (v.statut === "maintenance") alerts.push({ type: "warning", text: "Véhicule " + v.plaque + " en maintenance." });
      else if (v.prochainEntretien && new Date(v.prochainEntretien) <= soon) alerts.push({ type: "warning", text: "Entretien de " + v.plaque + " prévu le " + DB.fmtDate(v.prochainEntretien) + "." });
    });
    livreurs.forEach(function (l) {
      if (l.statut === "arret") alerts.push({ type: "warning", text: DB.livreurNomComplet(l) + " est en arrêt / indisponible." });
    });
    DB.list("materiels").forEach(function (m) {
      if (m.etat === "a_remplacer") alerts.push({ type: "danger", text: LM.escapeHtml(m.nom) + " à remplacer (" + DB.fmtNum(m.quantite) + " unités)." });
    });
    DB.list("ticketsReparation").forEach(function (t) {
      if (t.statut !== "nouveau" && t.statut !== "en_cours") return;
      var label = DB.materielLabel(t.materielType, t.materielId) || t.materielLabel || "Élément supprimé";
      if (t.immobilise) alerts.push({ type: "danger", text: "Ticket immobilisant sur " + LM.escapeHtml(label) + " — " + LM.escapeHtml(t.titre) + "." });
      else if (t.priorite === "urgente") alerts.push({ type: "warning", text: "Ticket urgent sur " + LM.escapeHtml(label) + " — " + LM.escapeHtml(t.titre) + "." });
    });

    content.innerHTML =
      (firstRun ? '<div class="card" style="border-left:4px solid var(--color-primary);"><h3>Bienvenue dans LivraisonManager</h3><p>Des données de démonstration ont été générées pour vous permettre d\'explorer l\'application (entrepôts, livreurs, véhicules et 75 jours d\'historique de livraisons). Vous pouvez les modifier ou les supprimer à tout moment.</p></div>' : "") +
      '<div class="card todo-card"><div class="card-header"><div><h2>À faire aujourd\'hui</h2><p>' + DB.fmtDate(DB.todayISO()) + ' — ce qui demande votre attention.</p></div></div>' +
        (todos.length ? '<div class="todo-list">' + todos.map(function (t) {
          return '<a class="todo-item todo-' + t.level + '" href="' + t.href + '"><span class="todo-dot"></span><span>' + LM.escapeHtml(t.text) + '</span><span class="todo-go">' + LM.icon("chevronRight") + '</span></a>';
        }).join("") + '</div>' : '<p class="text-sm text-faint" style="margin:0;">Rien d\'urgent aujourd\'hui. ✓</p>') +
      '</div>' +
      '<div class="dash-period"><span class="text-sm text-faint">Période des indicateurs :</span>' +
        '<div class="ticket-seg dash-seg"><button type="button" class="ticket-seg-btn' + (periodDays === 7 ? " active" : "") + '" data-period="7">7 jours</button><button type="button" class="ticket-seg-btn' + (periodDays === 30 ? " active" : "") + '" data-period="30">30 jours</button></div>' +
        '<span class="text-sm text-faint">du ' + DB.fmtDate(startIso) + ' au ' + DB.fmtDate(endIso) + ', comparé au ' + DB.fmtDate(pStartIso) + ' – ' + DB.fmtDate(pEndIso) + '</span></div>' +
      '<div class="grid grid-4" style="margin-bottom:16px;">' +
        kpi("truck", "Livraisons (" + periodDays + " j)", DB.fmtNum(nbLivraisons) + deltaHtml(cur.livraisons, prev.livraisons, false, lblPrev)) +
        kpi("box", "Bacs livrés (" + periodDays + " j)", DB.fmtNum(nbBacs) + deltaHtml(cur.bacs, prev.bacs, false, lblPrev)) +
        kpi("zones", "Kilomètres (" + periodDays + " j)", DB.fmtNum(Math.round(cur.km)) + deltaHtml(cur.km, prev.km, false, lblPrev)) +
        kpi("retard", "Retards signalés (" + periodDays + " j)", DB.fmtNum(cur.retards) + deltaHtml(cur.retards, prev.retards, true, lblPrev)) +
      '</div>' +
      '<div class="grid grid-4" style="margin-bottom:22px;">' +
        kpi("entrepot", "Entrepôts", DB.fmtNum(entrepots.length)) +
        kpi("livreur", "Livreurs actifs", DB.fmtNum(actifs) + " / " + DB.fmtNum(livreurs.length)) +
        kpi("wrench", "Tickets de réparation ouverts", DB.fmtNum(nbTicketsOuverts)) +
        kpi("truck", "Véhicules en service", DB.fmtNum(vehicules.filter(function (v) { return v.statut === "service"; }).length) + " / " + DB.fmtNum(vehicules.length)) +
      '</div>' +
      '<div class="grid" style="grid-template-columns: 1.4fr 1fr; gap:20px; align-items:start;">' +
        '<div class="card"><h2>Livraisons — 14 derniers jours</h2><div id="chartMini" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h2>Alertes</h2>' +
          (alerts.length ? alerts.slice(0, 8).map(function (a) {
            return '<div class="flex gap-8" style="align-items:center;padding:8px 0;border-bottom:1px solid var(--color-border);"><span class="badge badge-' + a.type + '"> </span><span class="text-sm">' + a.text + '</span></div>';
          }).join("") : '<p class="text-sm text-faint">Aucune alerte pour le moment.</p>') +
        '</div>' +
      '</div>' +
      '<h2 style="margin:26px 0 14px;">Accès rapide</h2>' +
      '<div class="grid grid-3">' +
        QUICK_LINKS.map(function (l) {
          return '<a class="card" href="' + l.href + '" style="display:block;text-decoration:none;color:inherit;">' +
            '<div class="kpi-icon" style="margin-bottom:10px;">' + LM.icon(l.icon) + '</div>' +
            '<h3 style="margin-bottom:4px;">' + l.title + '</h3><p class="text-sm mb-0">' + l.desc + '</p>' +
          '</a>';
        }).join("") +
      '</div>';

    content.querySelectorAll("[data-period]").forEach(function (b) {
      b.addEventListener("click", function () { periodDays = Number(b.getAttribute("data-period")) || 30; render(content, false); });
    });
    var bk = content.querySelector("[data-todo-backup]");
    if (bk) bk.addEventListener("click", function (e) { e.preventDefault(); DB.exportBackup(); LM.toast("Sauvegarde téléchargée.", "success"); if (window.LMTools) LMTools.refreshStatus(); render(content, false); });

    var d0 = new Date(); d0.setDate(d0.getDate() - 13);
    var days = []; for (var d = new Date(d0); d <= new Date(); d.setDate(d.getDate() + 1)) days.push(d.toISOString().slice(0, 10));
    var byDay = {};
    DB.list("livraisons").forEach(function (r) { byDay[r.date] = (byDay[r.date] || 0) + (Number(r.nbLivraisons) || 0); });
    LMCharts.lineChart(document.getElementById("chartMini"), {
      labels: days.map(function (iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); }),
      series: [{ name: "Livraisons", data: days.map(function (iso) { return byDay[iso] || 0; }) }],
      height: 240
    });
  }

  function kpi(iconName, label, value) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }
})();


/* ==== js/entrepots.js ==== */
/*! entrepots.js - Page de gestion des entrepôts */
(function () {
  "use strict";

  App.registerPage("entrepots", { title: "Entrepôts", subtitle: "Sites logistiques et zones de couverture", render: render });

  function render(content) {
    var entrepots = DB.list("entrepots");
    var livreurs = DB.list("livreurs");
    var vehicules = DB.list("vehicules");

    var totalCapacite = entrepots.reduce(function (a, e) { return a + (Number(e.capacite) || 0); }, 0);

    content.innerHTML =
      '<div class="grid grid-4" style="margin-bottom:22px;">' +
        kpi("entrepot", "Entrepôts", DB.fmtNum(entrepots.length)) +
        kpi("box", "Capacité totale (bacs)", DB.fmtNum(totalCapacite)) +
        kpi("livreur", "Livreurs rattachés", DB.fmtNum(livreurs.length)) +
        kpi("truck", "Véhicules rattachés", DB.fmtNum(vehicules.length)) +
      '</div>' +
      '<div class="card">' +
        '<div class="card-header"><div><h2>Liste des entrepôts</h2><p>Gérez vos sites, leurs responsables et leur capacité.</p></div>' +
        '<button class="btn btn-primary" id="btnAdd">' + LM.icon("plus") + ' Ajouter un entrepôt</button></div>' +
        '<div class="table-wrap"><table><thead><tr>' +
          '<th>Entrepôt</th><th>Ville</th><th>Responsable</th><th>Contact</th>' +
          '<th class="num">Capacité</th><th class="num">Rayon</th><th class="num">Livreurs</th><th class="num">Véhicules</th><th></th>' +
        '</tr></thead><tbody id="tbody"></tbody></table></div>' +
      '</div>';

    document.getElementById("btnAdd").addEventListener("click", function () { openForm(null); });
    renderRows();
    var poEnt = App.takePendingOpen("entrepot");
    if (poEnt && DB.get("entrepots", poEnt)) openForm(DB.get("entrepots", poEnt));

    function renderRows() {
      var tbody = document.getElementById("tbody");
      var rows = DB.list("entrepots");
      if (!rows.length) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="9">Aucun entrepôt pour le moment.</td></tr>';
        return;
      }
      tbody.innerHTML = rows.map(function (e) {
        var nbLivreurs = DB.list("livreurs").filter(function (l) { return DB.livreurAEntrepot(l, e.id); }).length;
        var nbVehicules = DB.list("vehicules").filter(function (v) { return v.entrepotId === e.id; }).length;
        var tagsHtml = (Array.isArray(e.tags) && e.tags.length) ?
          '<div class="text-faint text-sm" title="Anciens noms associés"><span class="icon-inline">' + LM.icon("tag") + '</span>' + e.tags.map(function (t) { return LM.escapeHtml(t); }).join(", ") + '</div>' : "";
        return '<tr>' +
          '<td><strong>' + LM.escapeHtml(e.nom) + '</strong><div class="text-faint text-sm">' + LM.escapeHtml(e.adresse || "") + '</div>' + tagsHtml + '</td>' +
          '<td>' + LM.escapeHtml(e.ville || "") + (e.codePostal ? ' (' + LM.escapeHtml(e.codePostal) + ')' : '') + '</td>' +
          '<td>' + LM.escapeHtml(e.responsable || "—") + '</td>' +
          '<td class="text-sm">' + LM.escapeHtml(e.telephone || "") + '<br><span class="text-faint">' + LM.escapeHtml(e.email || "") + '</span></td>' +
          '<td class="num">' + DB.fmtNum(e.capacite) + '</td>' +
          '<td class="num">' + (e.rayonKm ? e.rayonKm + " km" : "—") + '</td>' +
          '<td class="num">' + nbLivreurs + '</td>' +
          '<td class="num">' + nbVehicules + '</td>' +
          '<td class="actions">' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-edit="' + e.id + '" title="Modifier">' + LM.icon("edit") + '</button>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-del="' + e.id + '" title="Supprimer">' + LM.icon("trash") + '</button>' +
          '</td></tr>';
      }).join("");

      tbody.querySelectorAll("[data-edit]").forEach(function (btn) {
        btn.addEventListener("click", function () { openForm(DB.get("entrepots", btn.getAttribute("data-edit"))); });
      });
      tbody.querySelectorAll("[data-del]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var id = btn.getAttribute("data-del");
          var e = DB.get("entrepots", id);
          var nbLivreurs = DB.list("livreurs").filter(function (l) { return DB.livreurAEntrepot(l, id); }).length;
          var nbVehicules = DB.list("vehicules").filter(function (v) { return v.entrepotId === id; }).length;
          var warn = (nbLivreurs || nbVehicules) ?
            " " + nbLivreurs + " livreur(s) et " + nbVehicules + " véhicule(s) resteront sans entrepôt rattaché." : "";
          LM.confirmDialog("Supprimer l'entrepôt <strong>" + LM.escapeHtml(e.nom) + "</strong> ?" + warn, function () {
            DB.remove("entrepots", id);
            DB.logHistorique("Entrepôts", "suppression", "Suppression entrepôt : " + e.nom);
            LM.toast("Entrepôt supprimé.", "success");
            renderRows();
            refreshKpis();
          });
        });
      });
    }

    function refreshKpis() {
      render(content);
    }

    function openForm(existing) {
      var isEdit = !!existing;
      var e = existing || { nom: "", adresse: "", ville: "", codePostal: "", responsable: "", telephone: "", email: "", capacite: "", horaires: "", rayonKm: "", notes: "", tags: [] };

      LM.openModal({
        title: isEdit ? "Modifier l'entrepôt" : "Ajouter un entrepôt",
        wide: true,
        bodyHtml:
          '<form id="entForm">' +
            '<div class="form-row">' +
              field("Nom de l'entrepôt *", 'nom', e.nom, "text", true) +
              field("Ville *", 'ville', e.ville, "text", true) +
            '</div>' +
            '<div class="form-row">' +
              field("Adresse", 'adresse', e.adresse) +
              field("Code postal", 'codePostal', e.codePostal) +
            '</div>' +
            '<div class="form-row">' +
              field("Responsable", 'responsable', e.responsable) +
              field("Horaires", 'horaires', e.horaires, "text", false, "ex : 6h - 20h") +
            '</div>' +
            '<div class="form-row">' +
              field("Téléphone", 'telephone', e.telephone) +
              field("Email", 'email', e.email, "email") +
            '</div>' +
            '<div class="form-row">' +
              field("Capacité de stockage (nb de bacs)", 'capacite', e.capacite, "number") +
              field("Rayon de couverture (km)", 'rayonKm', e.rayonKm, "number", false, "Utilisé sur la carte des zones géographiques") +
            '</div>' +
            field("Tags / anciens noms", "tags", Array.isArray(e.tags) ? e.tags.join(", ") : "", "text", false, "Anciens noms de cet entrepôt (renommage, fusion de sites…), séparés par des virgules. Permet aux imports Excel de continuer à reconnaître l'entrepôt même si son nom a changé.") +
            '<div class="field"><label>Notes</label><textarea name="notes">' + LM.escapeHtml(e.notes || "") + '</textarea></div>' +
            (isEdit ? '<p class="text-sm text-faint">Position sur la carte : modifiable par glisser-déposer depuis la page <strong>Zones géographiques</strong>.</p>' : '') +
          '</form>',
        footerHtml: '<button class="btn btn-secondary" id="cancelBtn">Annuler</button><button class="btn btn-primary" id="saveBtn">' + (isEdit ? "Enregistrer" : "Ajouter") + '</button>',
        onMount: function (modal) {
          modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
          modal.querySelector("#saveBtn").addEventListener("click", function () {
            var form = modal.querySelector("#entForm");
            var fd = new FormData(form);
            var nom = (fd.get("nom") || "").toString().trim();
            var ville = (fd.get("ville") || "").toString().trim();
            if (!nom || !ville) { LM.toast("Le nom et la ville sont obligatoires.", "danger"); return; }
            var tags = (fd.get("tags") || "").toString().split(",")
              .map(function (t) { return t.trim(); })
              .filter(function (t) { return t.length > 0; });
            var payload = {
              nom: nom, ville: ville,
              adresse: (fd.get("adresse") || "").toString().trim(),
              codePostal: (fd.get("codePostal") || "").toString().trim(),
              responsable: (fd.get("responsable") || "").toString().trim(),
              horaires: (fd.get("horaires") || "").toString().trim(),
              telephone: (fd.get("telephone") || "").toString().trim(),
              email: (fd.get("email") || "").toString().trim(),
              capacite: Number(fd.get("capacite")) || 0,
              rayonKm: Number(fd.get("rayonKm")) || 0,
              tags: tags,
              notes: (fd.get("notes") || "").toString().trim()
            };
            var targetId = isEdit ? e.id : null;
            if (isEdit) {
              DB.update("entrepots", e.id, payload);
              var changes = DB.summarizeFieldChanges(e, payload, { adresse: "Adresse", codePostal: "Code postal", ville: "Ville", responsable: "Responsable", telephone: "Téléphone", email: "Email", capacite: "Capacité" });
              DB.logHistorique("Entrepôts", "modification", "Modification entrepôt : " + nom + (changes ? " -> " + changes : ""));
            } else {
              payload.x = 50; payload.y = 50;
              targetId = DB.add("entrepots", payload).id;
              DB.logHistorique("Entrepôts", "ajout", "Ajout entrepôt : " + nom);
            }
            var reattached = DB.reattachOrphanLivraisonsEntrepot(targetId);
            var msg = isEdit ? "Entrepôt mis à jour." : "Entrepôt ajouté. Placez-le sur la carte depuis la page Zones géographiques.";
            if (reattached > 0) { msg += " " + reattached + " livraison(s) passée(s) rattachée(s) grâce aux tags."; }
            LM.toast(msg, "success");
            LM.closeModal();
            render(content);
          });
        }
      });
    }
  }

  function field(label, name, value, type, required, hint) {
    type = type || "text";
    return '<div class="field"><label>' + label + '</label>' +
      '<input type="' + type + '" name="' + name + '" value="' + LM.escapeHtml(value !== undefined && value !== null ? value : "") + '"' + (required ? " required" : "") + ' />' +
      (hint ? '<div class="hint">' + hint + '</div>' : '') +
      '</div>';
  }

  function kpi(iconName, label, value) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }
})();


/* ==== js/livreurs.js ==== */
/*! livreurs.js - Page de gestion des livreurs */
(function () {
  "use strict";

  var STATUTS = {
    actif: { label: "Actif", cls: "badge-success" },
    conge: { label: "En congé", cls: "badge-info" },
    arret: { label: "Arrêt / absent", cls: "badge-warning" },
    inactif: { label: "Inactif", cls: "badge-muted" }
  };

  var filters = { entrepot: "", statut: "", q: "" };

  App.registerPage("livreurs", { title: "Livreurs", subtitle: "Équipe de livraison, affectations et statuts", render: render });

  // Badges d'échéances administratives (permis, visite médicale, fin de contrat) d'un livreur.
  function echeanceBadges(l) {
    var ech = DB.livreurEcheances(l, 30);
    var sc = DB.soldeConges(l);
    var extra = "";
    ["cp", "rtt"].forEach(function (t) {
      if (sc[t].depasse) extra += '<span class="badge badge-danger" title="' + sc[t].pris + ' jour(s) posé(s) pour un droit de ' + sc[t].droit + '">' + t.toUpperCase() + ' dépassé de ' + (-sc[t].restant) + ' j</span>';
    });
    if (!ech.length && !extra) return "";
    return '<div class="ech-badges">' + ech.map(function (e) {
      return '<span class="badge ' + (e.etat === "expire" ? "badge-danger" : "badge-warning") + '" title="' + LM.escapeHtml(e.label) + ' : ' + DB.fmtDate(e.date) + '">' +
        LM.escapeHtml(e.label) + (e.etat === "expire" ? " expiré" : " dans " + e.jours + " j") + '</span>';
    }).join("") + extra + '</div>';
  }

  // Tableau des soldes de congés de l'année pour tous les livreurs actifs (bloc repliable).
  function soldesCardHtml(livreurs) {
    var year = new Date().getFullYear();
    var rows = livreurs.filter(function (l) { return l.statut !== "inactif"; }).map(function (l) { return { l: l, sc: DB.soldeConges(l, year) }; })
      .filter(function (r) { return r.sc.cp.suivi || r.sc.rtt.suivi; });
    if (!rows.length) return "";
    var nbOver = rows.filter(function (r) { return r.sc.cp.depasse || r.sc.rtt.depasse; }).length;
    function cell(c) {
      if (!c.suivi) return '<span class="text-faint">—</span>';
      return '<span class="' + (c.depasse ? "sim-down" : "") + '"><strong>' + DB.fmtNum(c.restant) + '</strong> / ' + DB.fmtNum(c.droit) + '</span>' + (c.avenir ? '<div class="text-faint text-sm">dont ' + c.avenir + ' à venir</div>' : '');
    }
    return '<details class="card soldes-card"><summary><strong>Soldes de congés ' + year + '</strong> <span class="text-faint text-sm">— restants / droit annuel</span>' +
      (nbOver ? ' <span class="badge badge-danger">' + nbOver + ' dépassement' + (nbOver > 1 ? "s" : "") + '</span>' : '') + '</summary>' +
      '<div class="table-wrap" style="margin-top:12px;"><table><thead><tr><th>Livreur</th><th class="num">CP</th><th class="num">RTT</th><th></th></tr></thead><tbody>' +
      rows.sort(function (a, b) { return DB.livreurNomComplet(a.l).localeCompare(DB.livreurNomComplet(b.l), "fr"); }).map(function (r) {
        return '<tr><td>' + LM.escapeHtml(DB.livreurNomComplet(r.l)) + '</td><td class="num">' + cell(r.sc.cp) + '</td><td class="num">' + cell(r.sc.rtt) + '</td>' +
          '<td class="actions"><button class="btn btn-ghost btn-sm" data-ech-liv="' + r.l.id + '">Fiche</button></td></tr>';
      }).join("") + '</tbody></table></div></details>';
  }

  function echeancesCardHtml() {
    var all = DB.toutesEcheancesLivreurs(30);
    if (!all.length) return "";
    return '<div class="card ech-card"><div class="card-header"><div><h2>Documents et contrats à renouveler</h2>' +
      '<p>Permis, visites médicales et fins de contrat échus ou à moins de 30 jours.</p></div></div>' +
      '<div class="ech-list">' + all.map(function (e) {
        return '<button type="button" class="ech-item" data-ech-liv="' + e.livreur.id + '">' +
          '<span class="badge ' + (e.etat === "expire" ? "badge-danger" : "badge-warning") + '">' + (e.etat === "expire" ? "Échu" : "Bientôt") + '</span>' +
          '<strong>' + LM.escapeHtml(DB.livreurNomComplet(e.livreur)) + '</strong>' +
          '<span class="text-sm">' + LM.escapeHtml(e.label) + ' — ' + DB.fmtDate(e.date) + ' (' + (e.jours < 0 ? "dépassé de " + (-e.jours) + " j" : (e.jours === 0 ? "aujourd'hui" : "dans " + e.jours + " j")) + ')</span>' +
        '</button>';
      }).join("") + '</div></div>';
  }

  // Onglet « Historique » de la fiche d'un livreur : activité, retards, absences, véhicules.
  function historiqueHtml(l) {
    var today = DB.todayISO();
    var d30 = new Date(); d30.setDate(d30.getDate() - 29); var iso30 = d30.toISOString().slice(0, 10);
    var livs = DB.list("livraisons").filter(function (r) { return r.livreurId === l.id; }).sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); });
    var livs30 = livs.filter(function (r) { return r.date >= iso30 && r.date <= today; });
    function sum(arr, f) { return arr.reduce(function (a, r) { return a + (Number(r[f]) || 0); }, 0); }
    var livIds = {}; livs.forEach(function (r) { livIds[r.id] = r; });
    var retards = DB.list("retards").filter(function (r) { return livIds[r.livraisonId]; })
      .sort(function (a, b) { return (livIds[b.livraisonId].date || "").localeCompare(livIds[a.livraisonId].date || ""); });
    var absences = DB.list("planningEntrees").filter(function (e) { return e.livreurId === l.id && e.type && e.type !== "travail" && e.type !== "repos"; })
      .sort(function (a, b) { return b.date.localeCompare(a.date); });
    var atts = DB.attributionsLivreur(l.id);
    function stat(label, val) { return '<div class="lh-stat"><div class="lh-stat-v">' + val + '</div><div class="lh-stat-l">' + label + '</div></div>'; }

    var html = '<div class="lh-stats">' +
      stat("Livraisons (30 j)", DB.fmtNum(sum(livs30, "nbLivraisons"))) +
      stat("Livraisons (total)", DB.fmtNum(sum(livs, "nbLivraisons"))) +
      stat("Km (30 j)", DB.fmtNum(sum(livs30, "km"))) +
      stat("Retards signalés", DB.fmtNum(retards.length)) +
      stat("Jours d'absence", DB.fmtNum(absences.length)) +
    '</div>';

    var sc = DB.soldeConges(l);
    function congeStat(label, c) {
      if (!c.suivi) return '';
      return '<div class="lh-stat' + (c.depasse ? ' lh-stat-bad' : '') + '"><div class="lh-stat-v">' + DB.fmtNum(c.restant) + ' j</div><div class="lh-stat-l">' + label + ' restants (' + DB.fmtNum(c.pris) + ' / ' + DB.fmtNum(c.droit) + (c.avenir ? ', dont ' + c.avenir + ' à venir' : '') + ')</div></div>';
    }
    var congesHtml = congeStat("CP " + sc.year, sc.cp) + congeStat("RTT " + sc.year, sc.rtt);
    if (congesHtml) html += '<h3 class="lh-title">Congés ' + sc.year + '</h3><div class="lh-stats lh-stats-2">' + congesHtml + '</div>';

    html += '<h3 class="lh-title">Véhicules attribués</h3>';
    html += atts.length ? '<div class="table-wrap"><table><thead><tr><th>Véhicule</th><th>Du</th><th>Au</th></tr></thead><tbody>' + atts.slice(0, 8).map(function (a) {
      var v = DB.get("vehicules", a.vehiculeId);
      return '<tr><td>' + (v ? LM.escapeHtml(v.plaque) : '<span class="text-faint">Véhicule supprimé</span>') + '</td><td class="text-sm">' + DB.fmtDate(a.debut) + '</td><td class="text-sm">' + (a.fin ? DB.fmtDate(a.fin) : '<span class="badge badge-success">En cours</span>') + '</td></tr>';
    }).join("") + '</tbody></table></div>' : '<p class="text-sm text-faint">Aucun véhicule attribué pour l\'instant.</p>';

    html += '<h3 class="lh-title">Dernières livraisons</h3>';
    html += livs.length ? '<div class="table-wrap"><table><thead><tr><th>Date</th><th>Entrepôt</th><th class="num">Livraisons</th><th class="num">Bacs</th><th class="num">Km</th></tr></thead><tbody>' + livs.slice(0, 8).map(function (r) {
      return '<tr><td class="text-sm">' + DB.fmtDate(r.date) + '</td><td class="text-sm">' + LM.escapeHtml(r.entrepotNom || DB.entrepotNom(r.entrepotId) || "—") + '</td><td class="num">' + DB.fmtNum(r.nbLivraisons) + '</td><td class="num">' + DB.fmtNum(r.nbBacs) + '</td><td class="num">' + DB.fmtNum(r.km) + '</td></tr>';
    }).join("") + '</tbody></table></div>' : '<p class="text-sm text-faint">Aucune livraison enregistrée.</p>';

    html += '<h3 class="lh-title">Retards et absences</h3>';
    if (!retards.length && !absences.length) html += '<p class="text-sm text-faint">Aucun retard ni absence enregistré.</p>';
    else {
      html += '<ul class="lh-list">';
      retards.slice(0, 6).forEach(function (r) {
        var lv = livIds[r.livraisonId];
        var noms = (r.clients || []).map(function (c) { var cl = DB.get("clients", c.clientId); return cl ? cl.nom : ""; }).filter(Boolean).join(", ");
        html += '<li><span class="badge badge-warning">Retard</span> ' + DB.fmtDate(lv.date) + (noms ? ' — ' + LM.escapeHtml(noms) : '') + '</li>';
      });
      absences.slice(0, 6).forEach(function (e) {
        html += '<li><span class="badge badge-info">' + LM.escapeHtml(DB.listeLabel("typesAbsence", e.type) || "Absence") + '</span> ' + DB.fmtDate(e.date) + '</li>';
      });
      html += '</ul>';
    }
    return html;
  }

  function render(content) {
    var livreurs = DB.list("livreurs");
    var entrepots = DB.list("entrepots");
    var actifs = livreurs.filter(function (l) { return l.statut === "actif"; }).length;
    var indispo = livreurs.filter(function (l) { return l.statut === "conge" || l.statut === "arret"; }).length;

    content.innerHTML =
      '<div class="grid grid-4" style="margin-bottom:22px;">' +
        kpi("livreur", "Livreurs au total", DB.fmtNum(livreurs.length)) +
        kpi("check", "Actifs", DB.fmtNum(actifs)) +
        kpi("alert", "Indisponibles", DB.fmtNum(indispo)) +
        kpi("entrepot", "Entrepôts couverts", DB.fmtNum(entrepots.length)) +
      '</div>' +
      echeancesCardHtml() +
      soldesCardHtml(livreurs) +
      '<div class="card">' +
        '<div class="card-header"><div><h2>Équipe de livraison</h2><p>Gérez l\'affectation des livreurs aux entrepôts et véhicules.</p></div>' +
        '<button class="btn btn-primary" id="btnAdd">' + LM.icon("plus") + ' Ajouter un livreur</button></div>' +
        '<div class="form-row" style="margin-bottom:16px;">' +
          '<div class="field mb-0"><label>Recherche</label><input type="search" id="fq" placeholder="Nom, zone…" /></div>' +
          '<div class="field mb-0"><label>Entrepôt</label><select id="fEnt"><option value="">Tous les entrepôts</option>' +
            entrepots.map(function (e) { return '<option value="' + e.id + '">' + LM.escapeHtml(e.nom) + '</option>'; }).join("") +
          '</select></div>' +
          '<div class="field mb-0"><label>Statut</label><select id="fStatut"><option value="">Tous les statuts</option>' +
            Object.keys(STATUTS).map(function (k) { return '<option value="' + k + '">' + STATUTS[k].label + '</option>'; }).join("") +
          '</select></div>' +
        '</div>' +
        '<div class="table-wrap"><table><thead><tr>' +
          '<th>Livreur</th><th>Entrepôt</th><th>Véhicule</th><th>Zone</th><th>Statut</th><th>Embauche</th><th></th>' +
        '</tr></thead><tbody id="tbody"></tbody></table></div>' +
      '</div>';

    document.getElementById("btnAdd").addEventListener("click", function () { openForm(null); });
    document.getElementById("fq").addEventListener("input", function (e) { filters.q = e.target.value; renderRows(); });
    document.getElementById("fEnt").addEventListener("change", function (e) { filters.entrepot = e.target.value; renderRows(); });
    document.getElementById("fStatut").addEventListener("change", function (e) { filters.statut = e.target.value; renderRows(); });

    renderRows();
    content.querySelectorAll("[data-ech-liv]").forEach(function (b) {
      b.addEventListener("click", function () { openForm(DB.get("livreurs", b.getAttribute("data-ech-liv"))); });
    });
    var poLiv = App.takePendingOpen("livreur");
    if (poLiv && DB.get("livreurs", poLiv)) openForm(DB.get("livreurs", poLiv));

    function renderRows() {
      var tbody = document.getElementById("tbody");
      var q = DB.normalizeStr(filters.q);
      var rows = DB.list("livreurs").filter(function (l) {
        if (filters.entrepot && !DB.livreurAEntrepot(l, filters.entrepot)) return false;
        if (filters.statut && l.statut !== filters.statut) return false;
        var tagsStr = Array.isArray(l.tags) ? l.tags.join(" ") : "";
        if (q && DB.normalizeStr(DB.livreurNomComplet(l) + " " + (l.zone || "") + " " + tagsStr).indexOf(q) === -1) return false;
        return true;
      });

      if (!rows.length) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="7">Aucun livreur ne correspond aux filtres.</td></tr>';
        return;
      }

      tbody.innerHTML = rows.map(function (l) {
        var ents = (Array.isArray(l.entrepotIds) ? l.entrepotIds : []).map(function (id) { return DB.get("entrepots", id); }).filter(Boolean);
        var veh = l.vehiculeId ? DB.get("vehicules", l.vehiculeId) : null;
        var statut = STATUTS[l.statut] || STATUTS.inactif;
        var initials = ((l.prenom || "?")[0] + (l.nom || "?")[0]).toUpperCase();
        var tagsHtml = (Array.isArray(l.tags) && l.tags.length) ?
          '<div class="text-faint text-sm" title="Anciens noms / comptes associés"><span class="icon-inline">' + LM.icon("tag") + '</span>' + l.tags.map(function (t) { return LM.escapeHtml(t); }).join(", ") + '</div>' : "";
        return '<tr>' +
          '<td><div class="flex gap-10" style="align-items:center;"><span class="avatar">' + initials + '</span>' +
            '<div><strong>' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</strong><div class="text-faint text-sm">' + LM.escapeHtml(l.telephone || "") + '</div>' + tagsHtml + echeanceBadges(l) + '</div></div></td>' +
          '<td>' + (ents.length ? ents.map(function (e) { return LM.escapeHtml(e.nom); }).join(", ") : '<span class="text-faint">Non rattaché</span>') + '</td>' +
          '<td>' + (veh ? LM.escapeHtml(veh.plaque) + '<div class="text-faint text-sm">' + LM.escapeHtml(veh.type) + '</div>' : '<span class="text-faint">Aucun</span>') + '</td>' +
          '<td class="text-sm">' + LM.escapeHtml(l.zone || "—") + '</td>' +
          '<td><span class="badge ' + statut.cls + '">' + statut.label + '</span></td>' +
          '<td class="text-sm">' + DB.fmtDate(l.dateEmbauche) + '</td>' +
          '<td class="actions">' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-edit="' + l.id + '" title="Modifier">' + LM.icon("edit") + '</button>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-del="' + l.id + '" title="Supprimer">' + LM.icon("trash") + '</button>' +
          '</td></tr>';
      }).join("");

      tbody.querySelectorAll("[data-edit]").forEach(function (btn) {
        btn.addEventListener("click", function () { openForm(DB.get("livreurs", btn.getAttribute("data-edit"))); });
      });
      tbody.querySelectorAll("[data-del]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var id = btn.getAttribute("data-del");
          var l = DB.get("livreurs", id);
          LM.confirmDialog("Supprimer <strong>" + LM.escapeHtml(DB.livreurNomComplet(l)) + "</strong> ? L'historique de livraisons associé sera conservé.", function () {
            DB.syncAttribution(id, l.vehiculeId, null);
            DB.remove("livreurs", id);
            DB.logHistorique("Livreurs", "suppression", "Suppression livreur : " + DB.livreurNomComplet(l));
            LM.toast("Livreur supprimé.", "success");
            render(content);
          });
        });
      });
    }

    function openForm(existing) {
      var isEdit = !!existing;
      var l = existing || { prenom: "", nom: "", telephone: "", email: "", entrepotIds: [], vehiculeId: "", statut: "actif", dateEmbauche: DB.todayISO(), permis: "B", zone: "", notes: "", tags: [], droitCP: "", droitRTT: "", permisExpiration: "", visiteMedicale: "", finContrat: "" };
      var entrepots = DB.list("entrepots");

      // Un livreur peut être rattaché à plusieurs entrepôts : entIds est toujours un tableau
      // (éventuellement vide). Les véhicules proposés sont ceux de l'un de ces entrepôts,
      // plus le matériel/véhicules marqués "Tous les entrepôts".
      function vehiculeOptions(entIds, selected) {
        entIds = entIds || [];
        var vehicules = DB.list("vehicules").filter(function (v) {
          return !entIds.length || entIds.indexOf(v.entrepotId) !== -1 || v.entrepotId === DB.ENTREPOT_TOUS;
        });
        return '<option value="">Aucun</option>' + vehicules.map(function (v) {
          return '<option value="' + v.id + '"' + (v.id === selected ? " selected" : "") + '>' + LM.escapeHtml(v.plaque) + ' (' + v.type + ')</option>';
        }).join("");
      }

      LM.openModal({
        title: isEdit ? "Modifier le livreur" : "Ajouter un livreur",
        wide: true,
        bodyHtml: (isEdit ? '<div class="tabs"><button type="button" class="tab-btn active" data-ltab="info">Informations</button><button type="button" class="tab-btn" data-ltab="hist">Historique</button></div><div class="tab-panel active" data-lpanel="info">' : '') +
          '<form id="livForm">' +
            '<div class="form-row">' +
              field("Prénom *", "prenom", l.prenom, "text", true) +
              field("Nom *", "nom", l.nom, "text", true) +
            '</div>' +
            '<div class="form-row">' +
              field("Téléphone", "telephone", l.telephone) +
              field("Email", "email", l.email, "email") +
            '</div>' +
            '<div class="form-row">' +
              '<div class="field"><label>Entrepôts de rattachement</label><select name="entrepotIds" id="entSelect" multiple size="4">' +
                entrepots.map(function (e) { return '<option value="' + e.id + '"' + ((l.entrepotIds || []).indexOf(e.id) !== -1 ? " selected" : "") + '>' + LM.escapeHtml(e.nom) + '</option>'; }).join("") +
              '</select><div class="hint">Maintenez Ctrl (Cmd sur Mac) enfoncé pour sélectionner plusieurs entrepôts — un livreur peut être rattaché à plusieurs sites.</div></div>' +
              '<div class="field"><label>Véhicule assigné</label><select name="vehiculeId" id="vehSelect">' + vehiculeOptions(l.entrepotIds, l.vehiculeId) + '</select></div>' +
            '</div>' +
            '<div class="form-row">' +
              '<div class="field"><label>Statut</label><select name="statut">' +
                Object.keys(STATUTS).map(function (k) { return '<option value="' + k + '"' + (k === l.statut ? " selected" : "") + '>' + STATUTS[k].label + '</option>'; }).join("") +
              '</select></div>' +
              field("Date d'embauche", "dateEmbauche", l.dateEmbauche, "date") +
            '</div>' +
            '<div class="form-row">' +
              field("Permis", "permis", l.permis, "text", false, "ex : B, A2, C…") +
              field("Zone de livraison", "zone", l.zone, "text", false, "ex : Paris Nord / Saint-Denis") +
            '</div>' +
            '<div class="form-row">' +
              field("Permis valable jusqu'au", "permisExpiration", l.permisExpiration, "date") +
              field("Prochaine visite médicale", "visiteMedicale", l.visiteMedicale, "date") +
              field("Fin de contrat (CDD / intérim)", "finContrat", l.finContrat, "date") +
            '</div>' +
            '<div class="form-row">' +
              field("Droit annuel de CP (jours)", "droitCP", l.droitCP, "number", false, "Vide = valeur par défaut des Paramètres planning (" + DB.getPlanningReglages().droitCPDefaut + " j). Proratisé l'année d'embauche.") +
              field("Droit annuel de RTT (jours)", "droitRTT", l.droitRTT, "number", false, "Vide = valeur par défaut (" + DB.getPlanningReglages().droitRTTDefaut + " j). 0 = pas de suivi des RTT.") +
            '</div>' +
            field("Tags / anciens noms", "tags", Array.isArray(l.tags) ? l.tags.join(", ") : "", "text", false, "Anciens noms ou comptes recréés associés à ce livreur, séparés par des virgules. Utile si le site d'export vous oblige à recréer un compte : ajoutez l'ancien nom ici pour que les imports Excel continuent de le reconnaître.") +
            '<div class="field"><label>Notes</label><textarea name="notes">' + LM.escapeHtml(l.notes || "") + '</textarea></div>' +
          '</form>' + (isEdit ? '</div><div class="tab-panel" data-lpanel="hist">' + historiqueHtml(l) + '</div>' : ''),
        footerHtml: '<button class="btn btn-secondary" id="cancelBtn">Annuler</button><button class="btn btn-primary" id="saveBtn">' + (isEdit ? "Enregistrer" : "Ajouter") + '</button>',
        onMount: function (modal) {
          modal.querySelectorAll("[data-ltab]").forEach(function (tb) {
            tb.addEventListener("click", function () {
              var key = tb.getAttribute("data-ltab");
              modal.querySelectorAll("[data-ltab]").forEach(function (b) { b.classList.toggle("active", b === tb); });
              modal.querySelectorAll("[data-lpanel]").forEach(function (pn) { pn.classList.toggle("active", pn.getAttribute("data-lpanel") === key); });
            });
          });
          modal.querySelector("#entSelect").addEventListener("change", function (e) {
            var selected = Array.from(e.target.selectedOptions).map(function (o) { return o.value; });
            modal.querySelector("#vehSelect").innerHTML = vehiculeOptions(selected, null);
          });
          modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
          modal.querySelector("#saveBtn").addEventListener("click", function () {
            var form = modal.querySelector("#livForm");
            var fd = new FormData(form);
            var prenom = (fd.get("prenom") || "").toString().trim();
            var nom = (fd.get("nom") || "").toString().trim();
            if (!prenom || !nom) { LM.toast("Le prénom et le nom sont obligatoires.", "danger"); return; }
            var tags = (fd.get("tags") || "").toString().split(",")
              .map(function (t) { return t.trim(); })
              .filter(function (t) { return t.length > 0; });
            var payload = {
              prenom: prenom, nom: nom,
              telephone: (fd.get("telephone") || "").toString().trim(),
              email: (fd.get("email") || "").toString().trim(),
              entrepotIds: fd.getAll("entrepotIds").filter(Boolean),
              vehiculeId: (fd.get("vehiculeId") || "") || null,
              statut: fd.get("statut"),
              dateEmbauche: fd.get("dateEmbauche"),
              permis: (fd.get("permis") || "").toString().trim(),
              permisExpiration: fd.get("permisExpiration") || "",
              visiteMedicale: fd.get("visiteMedicale") || "",
              finContrat: fd.get("finContrat") || "",
              droitCP: (fd.get("droitCP") || "").toString().trim() === "" ? "" : Math.max(0, Number(fd.get("droitCP")) || 0),
              droitRTT: (fd.get("droitRTT") || "").toString().trim() === "" ? "" : Math.max(0, Number(fd.get("droitRTT")) || 0),
              zone: (fd.get("zone") || "").toString().trim(),
              tags: tags,
              notes: (fd.get("notes") || "").toString().trim()
            };
            var targetId = isEdit ? l.id : null;
            var nomComplet = prenom + " " + nom;
            if (isEdit) {
              DB.syncAttribution(l.id, l.vehiculeId, payload.vehiculeId);
              DB.update("livreurs", l.id, payload);
              var changes = DB.summarizeFieldChanges(l, payload, { telephone: "Téléphone", email: "Email", zone: "Zone", dateEmbauche: "Date d'embauche", permis: "Permis", permisExpiration: "Validité du permis", visiteMedicale: "Visite médicale", finContrat: "Fin de contrat", droitCP: "Droit de CP", droitRTT: "Droit de RTT" });
              DB.logHistorique("Livreurs", "modification", "Modification livreur : " + nomComplet + (changes ? " -> " + changes : ""));
            } else {
              targetId = DB.add("livreurs", payload).id;
              DB.syncAttribution(targetId, null, payload.vehiculeId);
              DB.logHistorique("Livreurs", "ajout", "Ajout livreur : " + nomComplet);
            }
            var reattached = DB.reattachOrphanLivraisons(targetId);
            var msg = isEdit ? "Livreur mis à jour." : "Livreur ajouté.";
            if (reattached > 0) { msg += " " + reattached + " livraison(s) passée(s) rattachée(s) grâce aux tags."; }
            LM.toast(msg, "success");
            LM.closeModal();
            render(content);
          });
        }
      });
    }
  }

  function field(label, name, value, type, required, hint) {
    type = type || "text";
    return '<div class="field"><label>' + label + '</label>' +
      '<input type="' + type + '" name="' + name + '" value="' + LM.escapeHtml(value !== undefined && value !== null ? value : "") + '"' + (required ? " required" : "") + ' />' +
      (hint ? '<div class="hint">' + hint + '</div>' : '') +
      '</div>';
  }

  function kpi(iconName, label, value) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }
})();



/* ==== js/materiel.js ==== */
/*! materiel.js - Page de gestion du matériel (véhicules + autre matériel) */
(function () {
  "use strict";

  // Les types de véhicules et catégories de matériel sont désormais des listes de référence
  // personnalisables depuis la page Annexes (DB.listeItems/listeLabel) plutôt que des objets figés,
  // afin de permettre à l'utilisateur d'ajouter ses propres catégories (ex. pièces mécaniques).
  function vehTypeLabel(key) { return DB.listeLabel("typesVehicule", key) || key || "—"; }
  function vehTypeOptions(selectedKey) {
    return DB.listeItems("typesVehicule").map(function (t) {
      return '<option value="' + t.key + '"' + (t.key === selectedKey ? " selected" : "") + '>' + LM.escapeHtml(t.label) + '</option>';
    }).join("");
  }
  function matCatLabel(key) { return DB.listeLabel("categoriesMateriel", key) || key || "—"; }
  function matCatOptions(selectedKey) {
    return DB.listeItems("categoriesMateriel").map(function (c) {
      return '<option value="' + c.key + '"' + (c.key === selectedKey ? " selected" : "") + '>' + LM.escapeHtml(c.label) + '</option>';
    }).join("");
  }

  var VEH_STATUTS = {
    service: { label: "En service", cls: "badge-success" },
    maintenance: { label: "En maintenance", cls: "badge-warning" },
    hors_service: { label: "Hors service", cls: "badge-danger" }
  };
  var MAT_ETATS = {
    bon: { label: "Bon état", cls: "badge-success" },
    moyen: { label: "État moyen", cls: "badge-warning" },
    a_remplacer: { label: "À remplacer", cls: "badge-danger" }
  };
  var activeTab = "vehicules";

  // Nombre de pannes (tickets de réparation hors contrôles) et coût cumulé des réparations
  // terminées pour un véhicule / un matériel.
  function panneStats(type, id) {
    var n = 0, cout = 0, ouverts = 0;
    DB.list("ticketsReparation").forEach(function (t) {
      if (t.materielType !== type || t.materielId !== id || (t.nature || "reparation") === "controle" || t.statut === "annule") return;
      n++;
      if (t.statut === "nouveau" || t.statut === "en_cours") ouverts++;
      cout += Number(t.cout) || 0;
    });
    return { n: n, cout: cout, ouverts: ouverts };
  }
  function panneCell(type, id) {
    var st = panneStats(type, id);
    if (!st.n) return '<span class="text-faint">—</span>';
    return '<strong>' + st.n + '</strong> panne' + (st.n > 1 ? "s" : "") + (st.cout ? '<div class="text-faint text-sm">' + DB.fmtEUR(st.cout) + ' cumulés</div>' : '');
  }

  // Rappel d'entretien au kilométrage affiché sous la date de prochain entretien.
  function entretienKmHtml(v) {
    var e = DB.vehiculeEntretienKm(v);
    if (!e) return "";
    if (e.etat === "depasse") return '<div><span class="badge badge-danger">Entretien dépassé de ' + DB.fmtNum(-e.restant) + ' km</span></div>';
    if (e.etat === "proche") return '<div><span class="badge badge-warning">Entretien dans ' + DB.fmtNum(e.restant) + ' km</span></div>';
    return '<div class="text-faint text-sm">Prochain : ' + DB.fmtNum(e.prochainKm) + ' km</div>';
  }

  App.registerPage("materiel", { title: "Matériel", subtitle: "Véhicules et équipements de livraison", render: render });

  function render(content) {
    // Recherche globale : bascule sur le bon onglet avant l'affichage.
    if (App.pendingOpen && App.pendingOpen.type === "vehicule") activeTab = "vehicules";
    else if (App.pendingOpen && App.pendingOpen.type === "materiel") activeTab = "materiels";
    var vehicules = DB.list("vehicules");
    var materiels = DB.list("materiels");
    var enService = vehicules.filter(function (v) { return v.statut === "service"; }).length;
    var enPanne = vehicules.filter(function (v) { return v.statut !== "service"; }).length;
    var totalBacs = materiels.filter(function (m) { return m.categorie === "bacs"; }).reduce(function (a, m) { return a + (Number(m.quantite) || 0); }, 0);

    var soonDate = new Date(); soonDate.setDate(soonDate.getDate() + 14);
    var entretiensProches = vehicules.filter(function (v) { return v.prochainEntretien && new Date(v.prochainEntretien) <= soonDate; }).length;

    content.innerHTML =
      '<div class="grid grid-4" style="margin-bottom:22px;">' +
        kpi("truck", "Véhicules", DB.fmtNum(vehicules.length)) +
        kpi("check", "En service", DB.fmtNum(enService)) +
        kpi("alert", "Entretiens proches / en panne", DB.fmtNum(entretiensProches + enPanne)) +
        kpi("box", "Bacs en stock", DB.fmtNum(totalBacs)) +
      '</div>' +
      '<div class="card">' +
        '<div class="tabs">' +
          '<button class="tab-btn' + (activeTab === "vehicules" ? " active" : "") + '" data-tab="vehicules">Véhicules</button>' +
          '<button class="tab-btn' + (activeTab === "materiels" ? " active" : "") + '" data-tab="materiels">Autre matériel</button>' +
        '</div>' +
        '<div id="tabVehicules" class="tab-panel' + (activeTab === "vehicules" ? " active" : "") + '"></div>' +
        '<div id="tabMateriels" class="tab-panel' + (activeTab === "materiels" ? " active" : "") + '"></div>' +
      '</div>';

    content.querySelectorAll(".tab-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        activeTab = btn.getAttribute("data-tab");
        render(content);
      });
    });

    renderVehicules(document.getElementById("tabVehicules"));
    renderMateriels(document.getElementById("tabMateriels"));
  }

  // ------------------------------------------------------------------
  // Véhicules
  // ------------------------------------------------------------------
  function renderVehicules(panel) {
    var entrepots = DB.list("entrepots");
    panel.innerHTML =
      '<div class="card-header" style="margin-top:6px;"><div><h3>Parc de véhicules</h3><p class="text-sm">Suivi de l\'état, du kilométrage et de l\'entretien.</p></div>' +
      '<div class="flex gap-8">' +
        '<button class="btn btn-pdf" id="btnExportFleetPdf">' + LM.icon("file") + ' Exporter le matériel en PDF</button>' +
        '<button class="btn btn-primary" id="btnAddVeh">' + LM.icon("plus") + ' Ajouter un véhicule</button>' +
      '</div></div>' +
      '<div class="table-wrap"><table><thead><tr>' +
        '<th>Plaque</th><th>Type</th><th>Entrepôt</th><th>Statut</th><th class="num">Km</th><th>Prochain entretien</th><th>Pannes · coût</th><th></th>' +
      '</tr></thead><tbody id="tbodyVeh"></tbody></table></div>';

    document.getElementById("btnAddVeh").addEventListener("click", function () { openVehForm(null); });
    document.getElementById("btnExportFleetPdf").addEventListener("click", exportFleetPdf);
    renderRows();
    var poVeh = App.takePendingOpen("vehicule");
    if (poVeh && DB.get("vehicules", poVeh)) openVehForm(DB.get("vehicules", poVeh));

    function renderRows() {
      var tbody = document.getElementById("tbodyVeh");
      var rows = DB.list("vehicules");
      if (!rows.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="8">Aucun véhicule enregistré.</td></tr>'; return; }
      var soonDate = new Date(); soonDate.setDate(soonDate.getDate() + 14);

      tbody.innerHTML = rows.map(function (v) {
        var ent = (v.entrepotId && v.entrepotId !== DB.ENTREPOT_TOUS) ? DB.get("entrepots", v.entrepotId) : null;
        var entLabel = v.entrepotId === DB.ENTREPOT_TOUS ? '<span class="badge badge-info">Tous les entrepôts</span>' : (ent ? LM.escapeHtml(ent.nom) : '<span class="text-faint">—</span>');
        var statut = VEH_STATUTS[v.statut] || VEH_STATUTS.service;
        var entretienSoon = v.prochainEntretien && new Date(v.prochainEntretien) <= soonDate;
        return '<tr>' +
          '<td><strong>' + LM.escapeHtml(v.plaque) + '</strong></td>' +
          '<td>' + vehTypeLabel(v.type) + '</td>' +
          '<td>' + entLabel + '</td>' +
          '<td><span class="badge ' + statut.cls + '">' + statut.label + '</span></td>' +
          '<td class="num">' + DB.fmtNum(v.km) + '</td>' +
          '<td class="text-sm">' + DB.fmtDate(v.prochainEntretien) + (entretienSoon ? ' <span class="badge badge-warning">Bientôt</span>' : '') + entretienKmHtml(v) + '</td>' +
          '<td class="text-sm">' + panneCell("vehicule", v.id) + '</td>' +
          '<td class="actions">' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-hist="' + v.id + '" title="Historique des réparations">' + LM.icon("clock") + '</button>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-controle="' + v.id + '" title="Nouveau contrôle général (check préventif)">' + LM.icon("eye") + '</button>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-ticket="' + v.id + '" title="Créer un ticket de réparation">' + LM.icon("wrench") + '</button>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-edit="' + v.id + '" title="Modifier">' + LM.icon("edit") + '</button>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-del="' + v.id + '" title="Supprimer">' + LM.icon("trash") + '</button>' +
          '</td></tr>';
      }).join("");

      tbody.querySelectorAll("[data-hist]").forEach(function (btn) {
        btn.addEventListener("click", function () { openVehiculeHistoryModal(DB.get("vehicules", btn.getAttribute("data-hist"))); });
      });
      tbody.querySelectorAll("[data-controle]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          App.pendingTicketRequest = { type: "vehicule", id: btn.getAttribute("data-controle"), nature: "controle" };
          location.hash = "#/reparations";
        });
      });
      tbody.querySelectorAll("[data-ticket]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          App.pendingTicketRequest = { type: "vehicule", id: btn.getAttribute("data-ticket") };
          location.hash = "#/reparations";
        });
      });
      tbody.querySelectorAll("[data-edit]").forEach(function (btn) {
        btn.addEventListener("click", function () { openVehForm(DB.get("vehicules", btn.getAttribute("data-edit"))); });
      });
      tbody.querySelectorAll("[data-del]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var id = btn.getAttribute("data-del");
          var v = DB.get("vehicules", id);
          var nbLivreurs = DB.list("livreurs").filter(function (l) { return l.vehiculeId === id; }).length;
          LM.confirmDialog("Supprimer le véhicule <strong>" + LM.escapeHtml(v.plaque) + "</strong> ?" + (nbLivreurs ? " " + nbLivreurs + " livreur(s) en seront détachés." : ""), function () {
            if (nbLivreurs) {
              DB.list("livreurs").filter(function (l) { return l.vehiculeId === id; }).forEach(function (l) { DB.syncAttribution(l.id, id, null); DB.update("livreurs", l.id, { vehiculeId: null }); });
            }
            DB.remove("vehicules", id);
            DB.logHistorique("Matériel", "suppression", "Suppression véhicule : " + v.plaque);
            LM.toast("Véhicule supprimé.", "success");
            renderRows();
          });
        });
      });
    }

    function openVehForm(existing) {
      var isEdit = !!existing;
      var v = existing || { plaque: "", type: "camionnette", entrepotId: "", statut: "service", km: "", dateAchat: "", prochainEntretien: "", intervalleEntretienKm: "", dernierEntretienKm: "", notes: "" };
      LM.openModal({
        title: isEdit ? "Modifier le véhicule" : "Ajouter un véhicule",
        wide: true,
        bodyHtml:
          '<form id="vehForm">' +
            '<div class="form-row">' +
              field("Plaque d'immatriculation *", "plaque", v.plaque, "text", true) +
              '<div class="field"><label>Type</label><select name="type">' +
                vehTypeOptions(v.type) +
              '</select></div>' +
            '</div>' +
            '<div class="form-row">' +
              '<div class="field"><label>Entrepôt</label><select name="entrepotId"><option value="">Aucun</option>' +
                '<option value="' + DB.ENTREPOT_TOUS + '"' + (v.entrepotId === DB.ENTREPOT_TOUS ? " selected" : "") + '>Tous les entrepôts</option>' +
                DB.list("entrepots").map(function (e) { return '<option value="' + e.id + '"' + (e.id === v.entrepotId ? " selected" : "") + '>' + LM.escapeHtml(e.nom) + '</option>'; }).join("") +
              '</select></div>' +
              '<div class="field"><label>Statut</label><select name="statut">' +
                Object.keys(VEH_STATUTS).map(function (k) { return '<option value="' + k + '"' + (k === v.statut ? " selected" : "") + '>' + VEH_STATUTS[k].label + '</option>'; }).join("") +
              '</select></div>' +
            '</div>' +
            '<div class="form-row">' +
              field("Kilométrage", "km", v.km, "number") +
              field("Date d'achat", "dateAchat", v.dateAchat, "date") +
            '</div>' +
            field("Prochain entretien", "prochainEntretien", v.prochainEntretien, "date") +
            '<div class="form-row">' +
              field("Entretien tous les (km)", "intervalleEntretienKm", v.intervalleEntretienKm, "number", false, "ex : 10000 — laissez vide pour ne pas suivre au kilométrage") +
              field("Km au dernier entretien", "dernierEntretienKm", v.dernierEntretienKm, "number", false, "Relevé du compteur lors du dernier entretien") +
            '</div>' +
            '<div class="field"><label>Notes</label><textarea name="notes">' + LM.escapeHtml(v.notes || "") + '</textarea></div>' +
          '</form>',
        footerHtml: '<button class="btn btn-secondary" id="cancelBtn">Annuler</button><button class="btn btn-primary" id="saveBtn">' + (isEdit ? "Enregistrer" : "Ajouter") + '</button>',
        onMount: function (modal) {
          modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
          modal.querySelector("#saveBtn").addEventListener("click", function () {
            var fd = new FormData(modal.querySelector("#vehForm"));
            var plaque = (fd.get("plaque") || "").toString().trim();
            if (!plaque) { LM.toast("La plaque d'immatriculation est obligatoire.", "danger"); return; }
            var payload = {
              plaque: plaque, type: fd.get("type"),
              entrepotId: fd.get("entrepotId") || null,
              statut: fd.get("statut"),
              km: Number(fd.get("km")) || 0,
              dateAchat: fd.get("dateAchat"),
              prochainEntretien: fd.get("prochainEntretien"),
              intervalleEntretienKm: (fd.get("intervalleEntretienKm") || "").toString().trim() === "" ? "" : (Number(fd.get("intervalleEntretienKm")) || 0),
              dernierEntretienKm: (fd.get("dernierEntretienKm") || "").toString().trim() === "" ? "" : (Number(fd.get("dernierEntretienKm")) || 0),
              notes: (fd.get("notes") || "").toString().trim()
            };
            if (isEdit) {
              DB.update("vehicules", v.id, payload);
              var changes = DB.summarizeFieldChanges(v, payload, { plaque: "Plaque", statut: "Statut", km: "Kilométrage", prochainEntretien: "Prochain entretien", intervalleEntretienKm: "Intervalle d'entretien (km)", dernierEntretienKm: "Km dernier entretien" });
              DB.logHistorique("Matériel", "modification", "Modification véhicule : " + plaque + (changes ? " -> " + changes : ""));
              LM.toast("Véhicule mis à jour.", "success");
            } else {
              DB.add("vehicules", payload);
              DB.logHistorique("Matériel", "ajout", "Ajout véhicule : " + plaque);
              LM.toast("Véhicule ajouté.", "success");
            }
            LM.closeModal();
            render(document.getElementById("content"));
          });
        }
      });
    }
  }

  // ------------------------------------------------------------------
  // Historique complet des réparations d'un véhicule
  // ------------------------------------------------------------------
  // Libellés locaux (non partagés avec reparations.js pour ne pas créer de dépendance
  // entre fichiers, à l'image de VEH_STATUT_LABELS déjà dupliqué côté reparations.js).
  var TICKET_STATUT_LABELS = { nouveau: "À réparer", en_cours: "En réparation", termine: "Réparé", annule: "Annulé" };
  var TICKET_STATUT_CLS = { nouveau: "badge-info", en_cours: "badge-warning", termine: "badge-success", annule: "badge-muted" };
  var TICKET_PRIO_LABELS = { basse: "Basse", normale: "Normale", haute: "Haute", urgente: "Urgente" };
  var TICKET_PRIO_CLS = { basse: "badge-muted", normale: "badge-info", haute: "badge-warning", urgente: "badge-danger" };
  var TICKET_NATURE_LABELS = { reparation: "Réparation", controle: "Contrôle" };
  var TICKET_NATURE_CLS = { reparation: "badge-info", controle: "badge-accent" };

  function openVehiculeHistoryModal(v) {
    if (!v) return;
    var tickets = DB.list("ticketsReparation").filter(function (t) { return t.materielType === "vehicule" && t.materielId === v.id; })
      .sort(function (a, b) { return (b.dateCreation || "").localeCompare(a.dateCreation || ""); });
    var nbOuverts = tickets.filter(function (t) { return t.statut === "nouveau" || t.statut === "en_cours"; }).length;
    var nbControles = tickets.filter(function (t) { return t.nature === "controle"; }).length;
    var coutTotal = tickets.reduce(function (a, t) { return a + (Number(t.cout) || 0); }, 0);
    var statut = VEH_STATUTS[v.statut] || VEH_STATUTS.service;
    var atts = DB.attributionsVehicule(v.id);

    var rowsHtml = tickets.length ? tickets.map(function (t) {
      var nature = t.nature || "reparation";
      return '<tr>' +
        '<td class="text-faint text-sm">' + LM.escapeHtml(DB.fmtTicketRef(t.ticketNumber)) + '</td>' +
        '<td><span class="badge ' + TICKET_NATURE_CLS[nature] + '">' + TICKET_NATURE_LABELS[nature] + '</span></td>' +
        '<td><strong>' + LM.escapeHtml(t.titre) + '</strong>' + (t.immobilise ? ' <span class="badge badge-danger">Immobilisant</span>' : '') + '</td>' +
        '<td><span class="badge ' + (TICKET_PRIO_CLS[t.priorite] || "badge-info") + '">' + (TICKET_PRIO_LABELS[t.priorite] || t.priorite) + '</span></td>' +
        '<td><span class="badge ' + (TICKET_STATUT_CLS[t.statut] || "badge-muted") + '">' + (TICKET_STATUT_LABELS[t.statut] || t.statut) + '</span></td>' +
        '<td class="text-sm">' + DB.fmtDate(t.dateCreation) + '</td>' +
        '<td class="text-sm">' + (t.dateFin ? DB.fmtDate(t.dateFin) : '<span class="text-faint">—</span>') + '</td>' +
        '<td class="num">' + (t.cout !== "" && t.cout !== undefined && t.cout !== null ? DB.fmtEUR(t.cout) : '—') + '</td>' +
        '<td class="actions"><button class="btn btn-ghost btn-sm btn-icon" data-openticket="' + t.id + '" title="Voir le ticket dans Réparations">' + LM.icon("edit") + '</button></td>' +
      '</tr>';
    }).join("") : '<tr class="empty-row"><td colspan="9">Aucun ticket de réparation pour ce véhicule.</td></tr>';

    LM.openModal({
      title: "Historique du véhicule — " + LM.escapeHtml(v.plaque),
      wide: true,
      bodyHtml:
        '<p class="text-sm text-faint" style="margin-top:0;">' + LM.escapeHtml(vehTypeLabel(v.type)) + ' · <span class="badge ' + statut.cls + '">' + statut.label + '</span> · ' + DB.fmtNum(v.km) + ' km</p>' +
        '<div class="grid grid-4" style="margin-bottom:18px;">' +
          kpi("wrench", "Tickets au total", DB.fmtNum(tickets.length)) +
          kpi("eye", "Dont contrôles", DB.fmtNum(nbControles)) +
          kpi("alert", "Tickets ouverts", DB.fmtNum(nbOuverts)) +
          kpi("euro", "Coût total réparations", DB.fmtEUR(coutTotal)) +
        '</div>' +
        '<div class="table-wrap"><table><thead><tr>' +
          '<th>Réf.</th><th>Nature</th><th>Titre</th><th>Priorité</th><th>Statut</th><th>Créé le</th><th>Terminé le</th><th class="num">Coût</th><th></th>' +
        '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>' +
        '<h3 style="margin:20px 0 8px;font-size:14px;">Historique des attributions (qui a eu ce véhicule)</h3>' +
        (atts.length ? '<div class="table-wrap"><table><thead><tr><th>Livreur</th><th>Du</th><th>Au</th><th class="num">Durée</th></tr></thead><tbody>' + atts.map(function (a) {
          var dur = DB.daysBetweenIso(a.debut || DB.todayISO(), a.fin || DB.todayISO());
          return '<tr><td>' + (DB.livreurNom(a.livreurId) ? LM.escapeHtml(DB.livreurNom(a.livreurId)) : '<span class="text-faint">Livreur supprimé</span>') + '</td>' +
            '<td class="text-sm">' + DB.fmtDate(a.debut) + '</td><td class="text-sm">' + (a.fin ? DB.fmtDate(a.fin) : '<span class="badge badge-success">En cours</span>') + '</td>' +
            '<td class="num text-sm">' + dur + ' j</td></tr>';
        }).join("") + '</tbody></table></div>' : '<p class="text-sm text-faint">Aucune attribution enregistrée pour ce véhicule.</p>'),
      footerHtml: '<button class="btn btn-secondary" id="closeHistBtn">Fermer</button>',
      onMount: function (modal) {
        modal.querySelector("#closeHistBtn").addEventListener("click", LM.closeModal);
        modal.querySelectorAll("[data-openticket]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            // Demande à la page Réparations d'ouvrir directement ce ticket existant en édition
            // (mécanisme jumeau de App.pendingTicketRequest, qui lui ne sert qu'à la création).
            App.pendingTicketOpenId = btn.getAttribute("data-openticket");
            LM.closeModal();
            location.hash = "#/reparations";
          });
        });
      }
    });
  }

  // ------------------------------------------------------------------
  // Export PDF du récapitulatif complet du parc de véhicules
  // ------------------------------------------------------------------
  function exportFleetPdf() {
    var vehicules = DB.list("vehicules");
    var materiels = DB.list("materiels");
    var entrepots = DB.list("entrepots");
    var COL = LM.PR_COL;
    function entLabelOf(id) {
      if (id === DB.ENTREPOT_TOUS) return "Tous les entrepôts";
      var e = id ? DB.get("entrepots", id) : null;
      return e ? e.nom : "—";
    }
    var enService = vehicules.filter(function (v) { return v.statut === "service"; }).length;
    var enMaintenance = vehicules.filter(function (v) { return v.statut === "maintenance"; }).length;
    var horsService = vehicules.filter(function (v) { return v.statut === "hors_service"; }).length;
    var kmTotal = vehicules.reduce(function (a, v) { return a + (Number(v.km) || 0); }, 0);
    var soonDate = new Date(); soonDate.setDate(soonDate.getDate() + 14);
    var entretiensProches = vehicules.filter(function (v) { return v.prochainEntretien && new Date(v.prochainEntretien) <= soonDate; }).length;
    var totalBacs = materiels.filter(function (m) { return m.categorie === "bacs"; }).reduce(function (a, m) { return a + (Number(m.quantite) || 0); }, 0);
    var qteTotale = materiels.reduce(function (a, m) { return a + (Number(m.quantite) || 0); }, 0);
    var aRemplacer = materiels.filter(function (m) { return m.etat === "a_remplacer"; }).length;
    var entKmAlertes = vehicules.filter(function (v) { var e = DB.vehiculeEntretienKm(v); return e && (e.etat === "depasse" || e.etat === "proche"); }).length;

    // Pannes et coûts cumulés (tous véhicules / matériels).
    var pannesTot = 0, coutTot = 0, ouvertsTot = 0;
    vehicules.forEach(function (v) { var p = panneStats("vehicule", v.id); pannesTot += p.n; coutTot += p.cout; ouvertsTot += p.ouverts; });
    materiels.forEach(function (m) { var p = panneStats("materiel", m.id); pannesTot += p.n; coutTot += p.cout; ouvertsTot += p.ouverts; });

    function kp(label, value) { return '<div class="pr-kpi"><div class="pr-kpi-label">' + label + '</div><div class="pr-kpi-value">' + value + '</div></div>'; }
    var body =
      '<div class="pr-kpis">' +
        kp("Véhicules", vehicules.length) +
        kp("En service", enService) +
        kp("En maintenance / hors service", enMaintenance + horsService) +
        kp("Entretiens proches / en panne", entretiensProches + (enMaintenance + horsService)) +
      '</div>' +
      '<div class="pr-kpis">' +
        kp("Km cumulés (compteurs)", DB.fmtNum(kmTotal)) +
        kp("Entretiens au km à surveiller", entKmAlertes) +
        kp("Bacs en stock", DB.fmtNum(totalBacs)) +
        kp("Pannes · coût cumulé", pannesTot + " · " + DB.fmtEUR(coutTot)) +
      '</div>';

    var statutBadgeCls = { service: "pr-badge-success", maintenance: "pr-badge-warning", hors_service: "pr-badge-danger" };

    // --- Véhicules -------------------------------------------------------------------------
    body += '<div class="pr-section-title">Détail du parc de véhicules (' + vehicules.length + ')</div>';
    if (!vehicules.length) {
      body += '<div class="pr-empty">Aucun véhicule enregistré.</div>';
    } else {
      body += LM.prStack([{ label: "Statut du parc", parts: [
          { value: enService, color: COL.ontime, title: "En service" },
          { value: enMaintenance, color: "#d98b1b", title: "En maintenance" },
          { value: horsService, color: COL.late, title: "Hors service" }], text: enService + " / " + vehicules.length + " en service" }]) +
        '<div class="pr-legend"><span><i style="background:' + COL.ontime + ';"></i>En service</span><span><i style="background:#d98b1b;"></i>En maintenance</span><span><i style="background:' + COL.late + ';"></i>Hors service</span></div>';
      var sorted = vehicules.slice().sort(function (a, b) { return (a.plaque || "").localeCompare(b.plaque || ""); });
      body +=
        '<table class="pr-table"><thead><tr>' +
          '<th>Plaque</th><th>Type</th><th>Entrepôt</th><th>Livreur(s)</th><th>Statut</th><th class="num">Km</th><th>Date d\'achat</th><th>Prochain entretien</th><th>Pannes · coût</th>' +
        '</tr></thead><tbody>' +
        sorted.map(function (v) {
          var statut = VEH_STATUTS[v.statut] || VEH_STATUTS.service;
          var soonFlag = v.prochainEntretien && new Date(v.prochainEntretien) <= soonDate;
          var livs = DB.list("livreurs").filter(function (l) { return l.vehiculeId === v.id; }).map(function (l) { return DB.livreurNomComplet(l); });
          var ek = DB.vehiculeEntretienKm(v);
          var ekTxt = !ek ? "" : (ek.etat === "depasse" ? '<div><span class="pr-badge pr-badge-danger">Entretien dépassé de ' + DB.fmtNum(-ek.restant) + ' km</span></div>' :
            ek.etat === "proche" ? '<div><span class="pr-badge pr-badge-warning">Entretien dans ' + DB.fmtNum(ek.restant) + ' km</span></div>' :
            '<div class="pr-desc">Prochain : ' + DB.fmtNum(ek.prochainKm) + ' km</div>');
          var ps = panneStats("vehicule", v.id);
          return '<tr>' +
            '<td style="white-space:nowrap;"><strong>' + LM.escapeHtml(v.plaque) + '</strong></td>' +
            '<td>' + LM.escapeHtml(vehTypeLabel(v.type)) + '</td>' +
            '<td>' + LM.escapeHtml(entLabelOf(v.entrepotId)) + '</td>' +
            '<td>' + (livs.length ? LM.escapeHtml(livs.join(", ")) : '<span class="pr-desc">—</span>') + '</td>' +
            '<td><span class="pr-badge ' + (statutBadgeCls[v.statut] || "pr-badge-neutral") + '">' + statut.label + '</span></td>' +
            '<td class="num">' + DB.fmtNum(v.km) + '</td>' +
            '<td>' + (v.dateAchat ? DB.fmtDate(v.dateAchat) : "—") + '</td>' +
            '<td>' + (v.prochainEntretien ? DB.fmtDate(v.prochainEntretien) : "—") + (soonFlag ? ' <span class="pr-badge pr-badge-warning">Bientôt</span>' : '') + ekTxt + '</td>' +
            '<td>' + (ps.n ? ps.n + ' panne' + (ps.n > 1 ? 's' : '') + (ps.cout ? '<div class="pr-desc">' + DB.fmtEUR(ps.cout) + ' cumulés</div>' : '') + (ps.ouverts ? '<div class="pr-desc">' + ps.ouverts + ' ouvert(s)</div>' : '') : '—') + '</td>' +
          '</tr>';
        }).join("") +
        '</tbody></table>';
    }

    // --- Autre matériel --------------------------------------------------------------------
    body += '<div class="pr-section-title">Autre matériel (' + materiels.length + ' référence(s) · ' + DB.fmtNum(qteTotale) + ' unité(s))</div>';
    if (!materiels.length) {
      body += '<div class="pr-empty">Aucun matériel enregistré.</div>';
    } else {
      var byCat = {};
      materiels.forEach(function (m) { var k = matCatLabel(m.categorie); byCat[k] = (byCat[k] || 0) + (Number(m.quantite) || 0); });
      body += '<div class="pr-sub">Quantités par catégorie</div>' +
        LM.prBars(Object.keys(byCat).map(function (k) { return { label: k, value: byCat[k], text: DB.fmtNum(byCat[k]) }; }).sort(function (a, b) { return b.value - a.value; }));
      var etatCls = { bon: "pr-badge-success", moyen: "pr-badge-warning", a_remplacer: "pr-badge-danger" };
      var sortedM = materiels.slice().sort(function (a, b) { return matCatLabel(a.categorie).localeCompare(matCatLabel(b.categorie), "fr") || (a.nom || "").localeCompare(b.nom || "", "fr"); });
      body += '<table class="pr-table"><thead><tr><th>Matériel</th><th>Catégorie</th><th>Entrepôt</th><th class="num">Quantité</th><th>État</th><th>Pannes · coût</th><th>Notes</th></tr></thead><tbody>' +
        sortedM.map(function (m) {
          var etat = MAT_ETATS[m.etat] || MAT_ETATS.bon;
          var ps = panneStats("materiel", m.id);
          return '<tr><td><strong>' + LM.escapeHtml(m.nom) + '</strong></td><td>' + LM.escapeHtml(matCatLabel(m.categorie)) + '</td><td>' + LM.escapeHtml(entLabelOf(m.entrepotId)) + '</td><td class="num">' + DB.fmtNum(m.quantite) + '</td>' +
            '<td><span class="pr-badge ' + (etatCls[m.etat] || "pr-badge-neutral") + '">' + etat.label + '</span></td>' +
            '<td>' + (ps.n ? ps.n + ' panne' + (ps.n > 1 ? 's' : '') + (ps.cout ? '<div class="pr-desc">' + DB.fmtEUR(ps.cout) + ' cumulés</div>' : '') + (ps.ouverts ? '<div class="pr-desc">' + ps.ouverts + ' ouvert(s)</div>' : '') : '—') + '</td>' +
            '<td>' + (m.notes ? LM.escapeHtml(m.notes) : '<span class="pr-desc">—</span>') + '</td></tr>';
        }).join("") + '</tbody></table>' +
        (aRemplacer ? '<p class="pr-desc">' + aRemplacer + ' référence(s) à remplacer.</p>' : '');
    }

    LM.printReport("Récapitulatif du matériel (véhicules et équipements)", body, {
      subtitle: LM.escapeHtml(entrepots.length + " entrepôt(s) desservi(s) · " + DB.fmtNum(kmTotal) + " km cumulés au compteur · " + ouvertsTot + " ticket(s) de réparation ouvert(s)")
    });
  }

  // ------------------------------------------------------------------
  // Autre matériel
  // ------------------------------------------------------------------
  function renderMateriels(panel) {
    panel.innerHTML =
      '<div class="card-header" style="margin-top:6px;"><div><h3>Autre matériel</h3><p class="text-sm">Bacs, chariots, scanners et équipements divers par entrepôt.</p></div>' +
      '<div class="flex gap-8"><button class="btn btn-pdf" id="btnExportMatPdf">' + LM.icon("file") + ' Exporter le matériel en PDF</button><button class="btn btn-primary" id="btnAddMat">' + LM.icon("plus") + ' Ajouter du matériel</button></div></div>' +
      '<div class="table-wrap"><table><thead><tr>' +
        '<th>Matériel</th><th>Catégorie</th><th>Entrepôt</th><th class="num">Quantité</th><th>État</th><th>Pannes · coût</th><th></th>' +
      '</tr></thead><tbody id="tbodyMat"></tbody></table></div>';

    document.getElementById("btnAddMat").addEventListener("click", function () { openMatForm(null); });
    document.getElementById("btnExportMatPdf").addEventListener("click", exportFleetPdf);
    renderRows();
    var poMat = App.takePendingOpen("materiel");
    if (poMat && DB.get("materiels", poMat)) openMatForm(DB.get("materiels", poMat));

    function renderRows() {
      var tbody = document.getElementById("tbodyMat");
      var rows = DB.list("materiels");
      if (!rows.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="7">Aucun matériel enregistré.</td></tr>'; return; }
      tbody.innerHTML = rows.map(function (m) {
        var ent = (m.entrepotId && m.entrepotId !== DB.ENTREPOT_TOUS) ? DB.get("entrepots", m.entrepotId) : null;
        var entLabel = m.entrepotId === DB.ENTREPOT_TOUS ? '<span class="badge badge-info">Tous les entrepôts</span>' : (ent ? LM.escapeHtml(ent.nom) : '<span class="text-faint">—</span>');
        var etat = MAT_ETATS[m.etat] || MAT_ETATS.bon;
        return '<tr>' +
          '<td><strong>' + LM.escapeHtml(m.nom) + '</strong>' + (m.notes ? '<div class="text-faint text-sm">' + LM.escapeHtml(m.notes) + '</div>' : '') + '</td>' +
          '<td>' + matCatLabel(m.categorie) + '</td>' +
          '<td>' + entLabel + '</td>' +
          '<td class="num">' + DB.fmtNum(m.quantite) + '</td>' +
          '<td><span class="badge ' + etat.cls + '">' + etat.label + '</span></td>' +
          '<td class="text-sm">' + panneCell("materiel", m.id) + '</td>' +
          '<td class="actions">' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-ticket="' + m.id + '" title="Créer un ticket de réparation">' + LM.icon("wrench") + '</button>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-edit="' + m.id + '" title="Modifier">' + LM.icon("edit") + '</button>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-del="' + m.id + '" title="Supprimer">' + LM.icon("trash") + '</button>' +
          '</td></tr>';
      }).join("");

      tbody.querySelectorAll("[data-ticket]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          App.pendingTicketRequest = { type: "materiel", id: btn.getAttribute("data-ticket") };
          location.hash = "#/reparations";
        });
      });
      tbody.querySelectorAll("[data-edit]").forEach(function (btn) {
        btn.addEventListener("click", function () { openMatForm(DB.get("materiels", btn.getAttribute("data-edit"))); });
      });
      tbody.querySelectorAll("[data-del]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var id = btn.getAttribute("data-del");
          var m = DB.get("materiels", id);
          LM.confirmDialog("Supprimer <strong>" + LM.escapeHtml(m.nom) + "</strong> ?", function () {
            DB.remove("materiels", id);
            DB.logHistorique("Matériel", "suppression", "Suppression matériel : " + m.nom);
            LM.toast("Matériel supprimé.", "success");
            renderRows();
          });
        });
      });
    }

    function openMatForm(existing) {
      var isEdit = !!existing;
      var m = existing || { nom: "", categorie: "bacs", quantite: "", entrepotId: "", etat: "bon", notes: "" };
      LM.openModal({
        title: isEdit ? "Modifier le matériel" : "Ajouter du matériel",
        bodyHtml:
          '<form id="matForm">' +
            field("Nom du matériel *", "nom", m.nom, "text", true) +
            '<div class="form-row">' +
              '<div class="field"><label>Catégorie</label><select name="categorie">' +
                matCatOptions(m.categorie) +
              '</select></div>' +
              field("Quantité", "quantite", m.quantite, "number") +
            '</div>' +
            '<div class="form-row">' +
              '<div class="field"><label>Entrepôt</label><select name="entrepotId"><option value="">Aucun</option>' +
                '<option value="' + DB.ENTREPOT_TOUS + '"' + (m.entrepotId === DB.ENTREPOT_TOUS ? " selected" : "") + '>Tous les entrepôts</option>' +
                DB.list("entrepots").map(function (e) { return '<option value="' + e.id + '"' + (e.id === m.entrepotId ? " selected" : "") + '>' + LM.escapeHtml(e.nom) + '</option>'; }).join("") +
              '</select></div>' +
              '<div class="field"><label>État</label><select name="etat">' +
                Object.keys(MAT_ETATS).map(function (k) { return '<option value="' + k + '"' + (k === m.etat ? " selected" : "") + '>' + MAT_ETATS[k].label + '</option>'; }).join("") +
              '</select></div>' +
            '</div>' +
            '<div class="field"><label>Notes</label><textarea name="notes">' + LM.escapeHtml(m.notes || "") + '</textarea></div>' +
          '</form>',
        footerHtml: '<button class="btn btn-secondary" id="cancelBtn">Annuler</button><button class="btn btn-primary" id="saveBtn">' + (isEdit ? "Enregistrer" : "Ajouter") + '</button>',
        onMount: function (modal) {
          modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
          modal.querySelector("#saveBtn").addEventListener("click", function () {
            var fd = new FormData(modal.querySelector("#matForm"));
            var nom = (fd.get("nom") || "").toString().trim();
            if (!nom) { LM.toast("Le nom du matériel est obligatoire.", "danger"); return; }
            var payload = {
              nom: nom, categorie: fd.get("categorie"),
              quantite: Number(fd.get("quantite")) || 0,
              entrepotId: fd.get("entrepotId") || null,
              etat: fd.get("etat"),
              notes: (fd.get("notes") || "").toString().trim()
            };
            if (isEdit) {
              DB.update("materiels", m.id, payload);
              var changes = DB.summarizeFieldChanges(m, payload, { nom: "Nom", categorie: "Catégorie", quantite: "Quantité", etat: "État" });
              DB.logHistorique("Matériel", "modification", "Modification matériel : " + nom + (changes ? " -> " + changes : ""));
              LM.toast("Matériel mis à jour.", "success");
            } else {
              DB.add("materiels", payload);
              DB.logHistorique("Matériel", "ajout", "Ajout matériel : " + nom);
              LM.toast("Matériel ajouté.", "success");
            }
            LM.closeModal();
            render(document.getElementById("content"));
          });
        }
      });
    }
  }

  function field(label, name, value, type, required, hint) {
    type = type || "text";
    return '<div class="field"><label>' + label + '</label>' +
      '<input type="' + type + '" name="' + name + '" value="' + LM.escapeHtml(value !== undefined && value !== null ? value : "") + '"' + (required ? " required" : "") + ' />' +
      (hint ? '<div class="hint">' + hint + '</div>' : '') +
      '</div>';
  }

  function kpi(iconName, label, value) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }
})();


/* ==== js/reparations.js ==== */
/*! reparations.js - Tickets de réparation (véhicules + autre matériel), suivi en Kanban et historique */
(function () {
  "use strict";

  var PRIORITES = {
    basse: { label: "Basse", cls: "badge-muted" },
    normale: { label: "Normale", cls: "badge-info" },
    haute: { label: "Haute", cls: "badge-warning" },
    urgente: { label: "Urgente", cls: "badge-danger" }
  };

  var STATUT_LABELS = { nouveau: "À réparer", en_cours: "En réparation", termine: "Réparé", annule: "Annulé" };

  // Un ticket peut représenter soit une réparation classique (suite à une panne signalée), soit un
  // contrôle général effectué spontanément par le réparateur (ex : vérification préventive d'un
  // vélo sans demande préalable). Les contrôles portent une check-list des parties inspectées.
  var NATURE_LABELS = { reparation: "Réparation", controle: "Contrôle / maintenance" };
  var NATURE_CLS = { reparation: "badge-info", controle: "badge-accent" };

  // Colonnes affichées en permanence dans le Kanban ; la colonne "Annulé" est optionnelle
  // (repliable) pour ne pas encombrer la vue de travail au quotidien.
  var COLONNES_BASE = [
    { key: "nouveau", label: "À réparer" },
    { key: "en_cours", label: "En réparation" },
    { key: "termine", label: "Réparé" }
  ];

  // Libellés d'état utilisés uniquement pour l'affichage dans le sélecteur de matériel du
  // formulaire de ticket (les vraies constantes vivent dans materiel.js, non partagées ici
  // pour ne pas créer de dépendance entre fichiers).
  var VEH_STATUT_LABELS = { service: "En service", maintenance: "En maintenance", hors_service: "Hors service" };
  var MAT_ETAT_LABELS = { bon: "Bon état", moyen: "État moyen", a_remplacer: "À remplacer" };

  var activeTab = "kanban";
  var kanbanFilters = { type: "", nature: "", q: "", entrepot: "" };
  var showAnnules = false;
  var histFilters = { q: "", statut: "", periode: "tout", nature: "" };
  var statsFilters = { periode: "90j", start: "", end: "", type: "" };

  App.registerPage("reparations", { title: "Réparations", subtitle: "Tickets de réparation véhicules et matériel", render: render });

  function render(content) {
    content.innerHTML =
      '<div class="grid grid-4" id="kpiRow" style="margin-bottom:22px;"></div>' +
      '<div class="card">' +
        '<div class="card-header"><div><h2>Suivi des réparations</h2><p>Kanban de suivi et historique complet des tickets, tous matériels confondus.</p></div>' +
          '<button class="btn btn-pdf" id="btnExportTicketsPdf">' + LM.icon("file") + ' Exporter en PDF</button>' +
        '</div>' +
        '<div class="tabs">' +
          '<button class="tab-btn' + (activeTab === "kanban" ? " active" : "") + '" data-tab="kanban">Suivi (Kanban)</button>' +
          '<button class="tab-btn' + (activeTab === "historique" ? " active" : "") + '" data-tab="historique">Historique des réparations</button>' +
          '<button class="tab-btn' + (activeTab === "statistiques" ? " active" : "") + '" data-tab="statistiques">Statistiques</button>' +
        '</div>' +
        '<div id="tabKanban" class="tab-panel' + (activeTab === "kanban" ? " active" : "") + '"></div>' +
        '<div id="tabHistorique" class="tab-panel' + (activeTab === "historique" ? " active" : "") + '"></div>' +
        '<div id="tabStatistiques" class="tab-panel' + (activeTab === "statistiques" ? " active" : "") + '"></div>' +
      '</div>';

    content.querySelectorAll("[data-tab]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        activeTab = btn.getAttribute("data-tab");
        render(content);
      });
    });

    document.getElementById("btnExportTicketsPdf").addEventListener("click", openExportPdfModal);

    renderKpis();
    if (activeTab === "kanban") renderKanban(document.getElementById("tabKanban"));
    else if (activeTab === "historique") renderHistorique(document.getElementById("tabHistorique"));
    else renderStatistiques(document.getElementById("tabStatistiques"));

    // Une autre page (ex : Matériel) peut demander l'ouverture immédiate d'un formulaire de
    // création de ticket pré-rempli pour un véhicule/matériel précis (req.nature === "controle"
    // pour ouvrir directement un contrôle général plutôt qu'une réparation classique).
    if (App.pendingTicketRequest) {
      var req = App.pendingTicketRequest;
      App.pendingTicketRequest = null;
      if (req.nature === "controle") openControleForm(null, req.id);
      else openTicketForm(null, req);
    }

    // ...ou l'ouverture directe d'un ticket EXISTANT (ex : depuis l'historique des réparations
    // d'un véhicule, page Matériel), par opposition à pendingTicketRequest qui ne sert qu'à
    // pré-remplir la création d'un nouveau ticket.
    if (App.pendingTicketOpenId) {
      var openId = App.pendingTicketOpenId;
      App.pendingTicketOpenId = null;
      var existingTicket = DB.get("ticketsReparation", openId);
      if (existingTicket) {
        if (existingTicket.nature === "controle") openControleForm(existingTicket);
        else openTicketForm(existingTicket, null);
      }
    }

    // ...ou l'ouverture d'un ticket demandée par la recherche globale (Ctrl + K).
    var poTicket = App.takePendingOpen("ticket");
    if (poTicket) {
      var poT = DB.get("ticketsReparation", poTicket);
      if (poT) { if (poT.nature === "controle") openControleForm(poT); else openTicketForm(poT, null); }
    }

    // ------------------------------------------------------------------
    // KPIs
    // ------------------------------------------------------------------
    function computeKpis() {
      var tickets = DB.list("ticketsReparation");
      var ouverts = tickets.filter(function (t) { return t.statut === "nouveau" || t.statut === "en_cours"; });
      var immobilisants = ouverts.filter(function (t) { return t.immobilise; });

      var end = new Date(); var start = new Date(); start.setDate(end.getDate() - 29);
      var startIso = start.toISOString().slice(0, 10), endIso = end.toISOString().slice(0, 10);
      var coutPeriode = tickets.filter(function (t) { return t.statut === "termine" && t.dateFin && t.dateFin >= startIso && t.dateFin <= endIso; })
        .reduce(function (a, t) { return a + (Number(t.cout) || 0); }, 0);

      var termines = tickets.filter(function (t) { return t.statut === "termine" && t.dateDebut && t.dateFin; });
      var dureeMoyenne = 0;
      if (termines.length) {
        var totalJours = termines.reduce(function (a, t) {
          var d1 = new Date(t.dateDebut), d2 = new Date(t.dateFin);
          return a + Math.max(0, Math.round((d2 - d1) / 86400000));
        }, 0);
        dureeMoyenne = totalJours / termines.length;
      }
      var enRetard = ouverts.filter(ticketEnRetard).length;
      return { ouverts: ouverts.length, enRetard: enRetard, immobilisants: immobilisants.length, coutPeriode: coutPeriode, dureeMoyenne: dureeMoyenne, nbTermines: termines.length };
    }

    function renderKpis() {
      var k = computeKpis();
      document.getElementById("kpiRow").innerHTML =
        kpi("wrench", "Tickets ouverts", DB.fmtNum(k.ouverts) + (k.enRetard ? ' <span class="badge badge-danger" title="Échéance dépassée" style="font-size:12px;vertical-align:middle;">' + k.enRetard + ' en retard</span>' : "")) +
        kpi("alert", "Dont immobilisants", DB.fmtNum(k.immobilisants)) +
        kpi("euro", "Coût réparations (30 derniers jours)", DB.fmtEUR(k.coutPeriode)) +
        kpi("clock", "Durée moyenne de réparation", k.nbTermines ? k.dureeMoyenne.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " j" : "—");
    }

    // ------------------------------------------------------------------
    // Onglet Kanban
    // ------------------------------------------------------------------
    function renderKanban(panel) {
      panel.innerHTML =
        '<div class="form-row" style="margin-top:14px;margin-bottom:16px;align-items:flex-end;">' +
          '<div class="field mb-0"><label>Recherche</label><input type="search" id="kq" placeholder="Matériel, titre…" value="' + LM.escapeHtml(kanbanFilters.q) + '" /></div>' +
          '<div class="field mb-0"><label>Type</label><select id="kType">' +
            '<option value=""' + (kanbanFilters.type === "" ? " selected" : "") + '>Tous types</option>' +
            '<option value="vehicule"' + (kanbanFilters.type === "vehicule" ? " selected" : "") + '>Véhicules</option>' +
            '<option value="materiel"' + (kanbanFilters.type === "materiel" ? " selected" : "") + '>Autre matériel</option>' +
          '</select></div>' +
          '<div class="field mb-0"><label>Entrepôt</label><select id="kEntrepot">' +
            '<option value="">Tous les entrepôts</option>' +
            DB.list("entrepots").map(function (e) { return '<option value="' + e.id + '"' + (kanbanFilters.entrepot === e.id ? " selected" : "") + '>' + LM.escapeHtml(e.nom) + '</option>'; }).join("") +
          '</select></div>' +
          '<div class="field mb-0"><label>Nature</label><select id="kNature">' +
            '<option value=""' + (kanbanFilters.nature === "" ? " selected" : "") + '>Tout</option>' +
            '<option value="reparation"' + (kanbanFilters.nature === "reparation" ? " selected" : "") + '>Réparations</option>' +
            '<option value="controle"' + (kanbanFilters.nature === "controle" ? " selected" : "") + '>Contrôles / maintenance</option>' +
          '</select></div>' +
          '<div class="field mb-0"><button class="btn btn-secondary btn-sm" id="btnToggleAnnules">' + (showAnnules ? "Masquer les annulés" : "Afficher les annulés") + '</button></div>' +
          '<div class="field mb-0" style="margin-left:auto;display:flex;gap:8px;">' +
            '<button class="btn btn-secondary" id="btnNewControle" title="Contrôle général effectué sans demande préalable (ex : vérification d\'un vélo)">' + LM.icon("eye") + ' Nouveau contrôle</button>' +
            '<button class="btn btn-primary" id="btnNewTicket">' + LM.icon("plus") + ' Nouveau ticket</button>' +
          '</div>' +
        '</div>' +
        '<div class="kanban-board" id="kanbanBoard"></div>';

      document.getElementById("kq").addEventListener("input", function (e) { kanbanFilters.q = e.target.value; renderBoard(); });
      document.getElementById("kType").addEventListener("change", function (e) { kanbanFilters.type = e.target.value; renderBoard(); });
      document.getElementById("kNature").addEventListener("change", function (e) { kanbanFilters.nature = e.target.value; renderBoard(); });
      document.getElementById("kEntrepot").addEventListener("change", function (e) { kanbanFilters.entrepot = e.target.value; renderBoard(); });
      document.getElementById("btnToggleAnnules").addEventListener("click", function () { showAnnules = !showAnnules; renderKanban(panel); });
      document.getElementById("btnNewTicket").addEventListener("click", function () { openTicketForm(null, null); });
      document.getElementById("btnNewControle").addEventListener("click", function () { openControleForm(null, null); });

      renderBoard();

      function renderBoard() {
        var board = document.getElementById("kanbanBoard");
        // Les contrôles (nature "controle") ont leur propre colonne, séparée des 3 colonnes de
        // statut de réparation : ils y restent groupés quel que soit leur statut calculé (RAS ou
        // anomalie détectée), pour ne pas se mélanger aux vraies réparations en cours/terminées.
        var colonnes = COLONNES_BASE.slice();
        colonnes.push({ key: "controle", label: "Contrôle", isControle: true, subtitle: "Contrôles / maintenance" });
        if (showAnnules) colonnes.push({ key: "annule", label: "Annulé" });

        var q = DB.normalizeStr(kanbanFilters.q);
        var tickets = DB.list("ticketsReparation").filter(function (t) {
          if (kanbanFilters.type && t.materielType !== kanbanFilters.type) return false;
          if (kanbanFilters.nature && (t.nature || "reparation") !== kanbanFilters.nature) return false;
          if (kanbanFilters.entrepot) {
            var tEnt = ticketEntrepotId(t);
            if (tEnt !== kanbanFilters.entrepot && tEnt !== DB.ENTREPOT_TOUS) return false;
          }
          if (q) {
            var hay = DB.normalizeStr(t.titre + " " + ticketMaterielCurrentLabel(t));
            if (hay.indexOf(q) === -1) return false;
          }
          return true;
        });

        board.innerHTML = colonnes.map(function (col) {
          var colTickets = (col.isControle ?
            tickets.filter(function (t) { return (t.nature || "reparation") === "controle"; }) :
            tickets.filter(function (t) { return t.statut === col.key && (t.nature || "reparation") !== "controle"; })
          ).sort(function (a, b) { return (b.dateCreation || "").localeCompare(a.dateCreation || ""); });
          return '<div class="kanban-col' + (col.isControle ? " kanban-col-controle" : "") + '">' +
            '<div class="kanban-col-header"><span>' + col.label + (col.subtitle ? '<span class="kanban-col-subtitle">' + col.subtitle + '</span>' : '') + '</span><span class="badge badge-muted">' + colTickets.length + '</span></div>' +
            '<div class="kanban-col-body"' + (col.isControle ? '' : ' data-dropzone="' + col.key + '"') + '>' +
              (colTickets.length ? colTickets.map(cardHtml).join("") : '<div class="kanban-empty">Aucun ticket</div>') +
            '</div>' +
          '</div>';
        }).join("");

        board.querySelectorAll("[data-ticket]").forEach(function (card) {
          card.addEventListener("dragstart", function (e) {
            e.dataTransfer.setData("text/plain", card.getAttribute("data-ticket"));
            e.dataTransfer.effectAllowed = "move";
            card.classList.add("dragging");
          });
          card.addEventListener("dragend", function () { card.classList.remove("dragging"); });
          card.addEventListener("click", function () {
            var tk = DB.get("ticketsReparation", card.getAttribute("data-ticket"));
            if (tk && tk.nature === "controle") openControleForm(tk);
            else openTicketForm(tk, null);
          });
        });

        board.querySelectorAll("[data-dropzone]").forEach(function (zone) {
          zone.addEventListener("dragover", function (e) { e.preventDefault(); zone.classList.add("drag-over"); });
          zone.addEventListener("dragleave", function () { zone.classList.remove("drag-over"); });
          zone.addEventListener("drop", function (e) {
            e.preventDefault();
            zone.classList.remove("drag-over");
            var ticketId = e.dataTransfer.getData("text/plain");
            handleDrop(ticketId, zone.getAttribute("data-dropzone"));
          });
        });
      }

      function handleDrop(ticketId, targetStatut) {
        var t = DB.get("ticketsReparation", ticketId);
        if (!t || t.statut === targetStatut) return;

        if (t.nature === "controle") {
          // Le statut d'un contrôle est déduit automatiquement de l'état des parties inspectées
          // (voir openControleForm) : on rouvre son formulaire pour ajuster la check-list plutôt
          // que de forcer un déplacement brut qui serait aussitôt recalculé au prochain enregistrement.
          openControleForm(t);
          return;
        }
        if (targetStatut === "termine") {
          // Clôturer un ticket nécessite un minimum d'informations sur la réparation :
          // on ouvre le formulaire pré-rempli plutôt que de valider le déplacement à l'aveugle.
          openTicketForm(t, null, { forceStatut: "termine" });
          return;
        }
        if (targetStatut === "annule") {
          LM.confirmDialog("Annuler ce ticket ?", function () {
            var patch = { statut: "annule" };
            if (!t.dateFin) patch.dateFin = DB.todayISO();
            DB.update("ticketsReparation", t.id, patch);
            DB.recalcEtatMateriel(t.materielType, t.materielId);
            DB.logHistorique("Réparations", "modification", "Ticket annulé : " + t.titre);
            LM.toast("Ticket annulé.", "success");
            renderBoard(); renderKpis();
          });
          return;
        }
        var patch = { statut: targetStatut };
        if (targetStatut === "en_cours" && !t.dateDebut) patch.dateDebut = DB.todayISO();
        DB.update("ticketsReparation", t.id, patch);
        DB.recalcEtatMateriel(t.materielType, t.materielId);
        DB.logHistorique("Réparations", "modification", "Ticket déplacé : " + t.titre + " -> " + STATUT_LABELS[targetStatut]);
        LM.toast("Ticket déplacé vers « " + STATUT_LABELS[targetStatut] + " ».", "success");
        renderBoard(); renderKpis();
      }
    }

    function cardHtml(t) {
      var typeIcon = t.materielType === "vehicule" ? "truck" : "box";
      var prio = PRIORITES[t.priorite] || PRIORITES.normale;
      return '<div class="kanban-card" draggable="true" data-ticket="' + t.id + '">' +
        '<div class="kanban-card-top"><span class="kanban-card-type">' + LM.icon(typeIcon) + LM.escapeHtml(ticketMaterielCurrentLabel(t)) + '</span>' +
          '<span class="text-faint text-sm">' + LM.escapeHtml(DB.fmtTicketRef(t.ticketNumber)) + '</span></div>' +
        '<div class="kanban-card-title">' + LM.escapeHtml(t.titre) + '</div>' +
        '<div class="kanban-card-meta">' +
          (t.nature === "controle" ? '<span class="badge ' + (t.statut === "nouveau" ? "badge-danger" : "badge-success") + '">' + (t.statut === "nouveau" ? "Anomalie détectée" : "RAS") + '</span>' : '') +
          '<span class="badge ' + prio.cls + '">' + prio.label + '</span>' +
          (t.immobilise ? '<span class="badge badge-danger">Immobilisé</span>' : '') +
          (t.partieConcernee ? '<span class="chip">' + LM.icon("wrench") + LM.escapeHtml(DB.listeLabel("partiesControle", t.partieConcernee) || "Partie supprimée") + '</span>' : '') +
          (t.reparateur ? '<span class="chip">' + LM.escapeHtml(t.reparateur) + '</span>' : '') +
        '</div>' +
        '<div class="kanban-card-date text-faint text-sm">Créé le ' + DB.fmtDate(t.dateCreation) +
          (t.dateEcheance && t.statut !== "termine" && t.statut !== "annule" ? ' · <span class="' + (ticketEnRetard(t) ? "kanban-late" : "") + '">Échéance ' + DB.fmtDate(t.dateEcheance) + (ticketEnRetard(t) ? " (dépassée)" : "") + '</span>' : '') +
          ((t.coutEstime !== "" && t.coutEstime !== undefined && t.coutEstime !== null && t.statut !== "termine" && t.statut !== "annule") ? ' · ~' + DB.fmtEUR(t.coutEstime) : '') +
        '</div>' +
      '</div>';
    }

    // ------------------------------------------------------------------
    // Onglet Historique
    // ------------------------------------------------------------------
    function renderHistorique(panel) {
      panel.innerHTML =
        '<div class="form-row" style="margin-top:14px;margin-bottom:10px;align-items:flex-end;">' +
          '<div class="field mb-0"><label>Recherche</label><input type="search" id="hq" placeholder="Matériel, titre, réparateur…" value="' + LM.escapeHtml(histFilters.q) + '" /></div>' +
          '<div class="field mb-0"><label>Statut</label><select id="hStatut">' +
            '<option value=""' + (histFilters.statut === "" ? " selected" : "") + '>Terminés et annulés</option>' +
            '<option value="termine"' + (histFilters.statut === "termine" ? " selected" : "") + '>Terminés uniquement</option>' +
            '<option value="annule"' + (histFilters.statut === "annule" ? " selected" : "") + '>Annulés uniquement</option>' +
          '</select></div>' +
          '<div class="field mb-0"><label>Nature</label><select id="hNature">' +
            '<option value=""' + (histFilters.nature === "" ? " selected" : "") + '>Tout</option>' +
            '<option value="reparation"' + (histFilters.nature === "reparation" ? " selected" : "") + '>Réparations</option>' +
            '<option value="controle"' + (histFilters.nature === "controle" ? " selected" : "") + '>Contrôles / maintenance</option>' +
          '</select></div>' +
          '<div class="field mb-0"><label>Période</label><select id="hPeriode">' +
            '<option value="tout"' + (histFilters.periode === "tout" ? " selected" : "") + '>Toute la période</option>' +
            '<option value="30j"' + (histFilters.periode === "30j" ? " selected" : "") + '>30 derniers jours</option>' +
            '<option value="90j"' + (histFilters.periode === "90j" ? " selected" : "") + '>90 derniers jours</option>' +
          '</select></div>' +
        '</div>' +
        '<p class="text-sm" id="histSummary"></p>' +
        '<div class="table-wrap"><table><thead><tr>' +
          '<th>Réf.</th><th>Nature</th><th>Matériel</th><th>Titre</th><th>Priorité</th><th>Réparateur</th><th>Créé le</th><th>Terminé le</th><th class="num">Durée (j)</th><th class="num">Coût</th><th>Statut</th><th></th>' +
        '</tr></thead><tbody id="histBody"></tbody></table></div>';

      document.getElementById("hq").addEventListener("input", function (e) { histFilters.q = e.target.value; renderRows(); });
      document.getElementById("hStatut").addEventListener("change", function (e) { histFilters.statut = e.target.value; renderRows(); });
      document.getElementById("hNature").addEventListener("change", function (e) { histFilters.nature = e.target.value; renderRows(); });
      document.getElementById("hPeriode").addEventListener("change", function (e) { histFilters.periode = e.target.value; renderRows(); });

      renderRows();

      function renderRows() {
        var q = DB.normalizeStr(histFilters.q);
        var rows = DB.list("ticketsReparation").filter(function (t) {
          if (t.statut !== "termine" && t.statut !== "annule") return false;
          if (histFilters.statut && t.statut !== histFilters.statut) return false;
          if (histFilters.nature && (t.nature || "reparation") !== histFilters.nature) return false;
          if (q) {
            var hay = DB.normalizeStr(t.titre + " " + ticketMaterielCurrentLabel(t) + " " + (t.reparateur || ""));
            if (hay.indexOf(q) === -1) return false;
          }
          if (histFilters.periode !== "tout") {
            var days = histFilters.periode === "30j" ? 29 : 89;
            var limit = new Date(); limit.setDate(limit.getDate() - days);
            var limitIso = limit.toISOString().slice(0, 10);
            var refDate = t.dateFin || t.dateCreation;
            if (refDate < limitIso) return false;
          }
          return true;
        }).sort(function (a, b) { return (b.dateFin || b.dateCreation || "").localeCompare(a.dateFin || a.dateCreation || ""); });

        var totalCout = rows.reduce(function (a, t) { return a + (Number(t.cout) || 0); }, 0);
        document.getElementById("histSummary").textContent = rows.length + " ticket(s) — coût total : " + DB.fmtEUR(totalCout);

        var tbody = document.getElementById("histBody");
        if (!rows.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="12">Aucun ticket ne correspond aux filtres.</td></tr>'; return; }

        tbody.innerHTML = rows.map(function (t) {
          var prio = PRIORITES[t.priorite] || PRIORITES.normale;
          var duree = (t.dateDebut && t.dateFin) ? Math.max(0, Math.round((new Date(t.dateFin) - new Date(t.dateDebut)) / 86400000)) : null;
          var statutCls = t.statut === "termine" ? "badge-success" : "badge-muted";
          var nature = t.nature || "reparation";
          return '<tr>' +
            '<td class="text-sm text-faint">' + LM.escapeHtml(DB.fmtTicketRef(t.ticketNumber)) + '</td>' +
            '<td><span class="badge ' + NATURE_CLS[nature] + '">' + NATURE_LABELS[nature] + '</span></td>' +
            '<td><strong>' + LM.escapeHtml(ticketMaterielCurrentLabel(t)) + '</strong><div class="text-faint text-sm">' + LM.escapeHtml(t.titre) + '</div></td>' +
            '<td class="text-sm">' + LM.escapeHtml(t.titre) + '</td>' +
            '<td><span class="badge ' + prio.cls + '">' + prio.label + '</span></td>' +
            '<td>' + (t.reparateur ? LM.escapeHtml(t.reparateur) : '<span class="text-faint">—</span>') + '</td>' +
            '<td class="text-sm">' + DB.fmtDate(t.dateCreation) + '</td>' +
            '<td class="text-sm">' + (t.dateFin ? DB.fmtDate(t.dateFin) : '<span class="text-faint">—</span>') + '</td>' +
            '<td class="num">' + (duree !== null ? duree : '—') + '</td>' +
            '<td class="num">' + (t.cout !== "" && t.cout !== undefined && t.cout !== null ? DB.fmtEUR(t.cout) : '—') + '</td>' +
            '<td><span class="badge ' + statutCls + '">' + STATUT_LABELS[t.statut] + '</span></td>' +
            '<td class="actions">' +
              '<button class="btn btn-ghost btn-sm" data-reopen="' + t.id + '">Rouvrir</button> ' +
              '<button class="btn btn-ghost btn-sm btn-icon" data-view="' + t.id + '" title="Voir le détail">' + LM.icon("edit") + '</button>' +
            '</td>' +
          '</tr>';
        }).join("");

        tbody.querySelectorAll("[data-view]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var tk = DB.get("ticketsReparation", btn.getAttribute("data-view"));
            if (tk.nature === "controle") openControleForm(tk);
            else openTicketForm(tk, null);
          });
        });
        tbody.querySelectorAll("[data-reopen]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var id = btn.getAttribute("data-reopen");
            var t = DB.get("ticketsReparation", id);
            if (t.nature === "controle") { openControleForm(t); return; }
            DB.update("ticketsReparation", id, { statut: "en_cours" });
            DB.recalcEtatMateriel(t.materielType, t.materielId);
            DB.logHistorique("Réparations", "modification", "Ticket rouvert : " + t.titre);
            LM.toast("Ticket rouvert.", "success");
            renderRows(); renderKpis();
          });
        });
      }
    }

    // ------------------------------------------------------------------
    // Onglet Statistiques : quelles parties tombent le plus souvent en panne, quels véhicules/
    // matériels et réparateurs reviennent le plus souvent, et l'évolution dans le temps. Combine
    // les réparations classiques (champ "Partie concernée") et les anomalies détectées lors des
    // contrôles (check-list), pour donner une vue complète sans ressaisie.
    // ------------------------------------------------------------------
    function renderStatistiques(panel) {
      panel.innerHTML =
        '<div class="form-row" style="margin-top:14px;margin-bottom:6px;align-items:flex-end;">' +
          '<div class="field mb-0"><label>Période</label><select id="stPeriode">' +
            '<option value="30j"' + (statsFilters.periode === "30j" ? " selected" : "") + '>30 derniers jours</option>' +
            '<option value="90j"' + (statsFilters.periode === "90j" ? " selected" : "") + '>90 derniers jours</option>' +
            '<option value="12m"' + (statsFilters.periode === "12m" ? " selected" : "") + '>12 derniers mois</option>' +
            '<option value="tout"' + (statsFilters.periode === "tout" ? " selected" : "") + '>Toute la période</option>' +
            '<option value="custom"' + (statsFilters.periode === "custom" ? " selected" : "") + '>Période personnalisée</option>' +
          '</select></div>' +
          '<div class="field mb-0" id="stCustomStartWrap" style="' + (statsFilters.periode === "custom" ? "" : "display:none;") + '"><label>Du</label><input type="date" id="stCustomStart" value="' + statsFilters.start + '" /></div>' +
          '<div class="field mb-0" id="stCustomEndWrap" style="' + (statsFilters.periode === "custom" ? "" : "display:none;") + '"><label>Au</label><input type="date" id="stCustomEnd" value="' + statsFilters.end + '" /></div>' +
          '<div class="field mb-0"><label>Type de matériel</label><select id="stType">' +
            '<option value=""' + (statsFilters.type === "" ? " selected" : "") + '>Tous types</option>' +
            '<option value="vehicule"' + (statsFilters.type === "vehicule" ? " selected" : "") + '>Véhicules</option>' +
            '<option value="materiel"' + (statsFilters.type === "materiel" ? " selected" : "") + '>Autre matériel</option>' +
          '</select></div>' +
        '</div>' +
        '<div class="grid grid-4" id="statsKpiRow" style="margin-bottom:22px;"></div>' +
        '<div class="grid grid-2">' +
          '<div class="card"><h3>Parties les plus sujettes à réparation</h3><p class="text-sm">Réparations avec une « Partie concernée » renseignée, et anomalies détectées lors des contrôles. Liste des parties personnalisable depuis Annexes.</p><div id="stChartParts" style="margin-top:10px;"></div></div>' +
          '<div class="card"><h3>Réparations par priorité</h3><p class="text-sm">Sur la période sélectionnée ci-dessus.</p><div id="stChartPrio" style="margin-top:10px;"></div></div>' +
        '</div>' +
        '<div class="card"><h3>Évolution mensuelle</h3><p class="text-sm">Tickets créés par mois, sur les 12 derniers mois (indépendant du filtre de période ci-dessus).</p><div id="stChartEvo" style="margin-top:10px;"></div></div>' +
        '<div class="grid grid-2">' +
          '<div class="card"><h3>Véhicules / matériel les plus sujets aux pannes</h3><p class="text-sm">Nombre de réparations sur la période sélectionnée.</p><div class="table-wrap" style="margin-top:10px;"><table><thead><tr><th>Élément</th><th class="num">Réparations</th><th class="num">Coût total</th><th>Dernière intervention</th></tr></thead><tbody id="stTopMateriel"></tbody></table></div></div>' +
          '<div class="card"><h3>Réparateurs les plus sollicités</h3><p class="text-sm">Réparations et contrôles confondus, sur la période sélectionnée.</p><div class="table-wrap" style="margin-top:10px;"><table><thead><tr><th>Réparateur</th><th class="num">Interventions</th><th class="num">Coût total</th></tr></thead><tbody id="stTopReparateurs"></tbody></table></div></div>' +
        '</div>';

      document.getElementById("stPeriode").addEventListener("change", function (e) {
        statsFilters.periode = e.target.value;
        renderStatistiques(panel);
      });
      var stCustomStart = document.getElementById("stCustomStart");
      if (stCustomStart) stCustomStart.addEventListener("change", function (e) { statsFilters.start = e.target.value; refreshAll(); });
      var stCustomEnd = document.getElementById("stCustomEnd");
      if (stCustomEnd) stCustomEnd.addEventListener("change", function (e) { statsFilters.end = e.target.value; refreshAll(); });
      document.getElementById("stType").addEventListener("change", function (e) { statsFilters.type = e.target.value; refreshAll(); });

      refreshAll();

      function statsRange() {
        if (statsFilters.periode === "tout") return { start: null, end: null };
        if (statsFilters.periode === "custom") return { start: statsFilters.start || null, end: statsFilters.end || null };
        var days = statsFilters.periode === "30j" ? 29 : (statsFilters.periode === "90j" ? 89 : 364);
        var limit = new Date(); limit.setDate(limit.getDate() - days);
        return { start: limit.toISOString().slice(0, 10), end: null };
      }

      function inRange(t, range) {
        var d = t.dateCreation || "";
        if (range.start && d < range.start) return false;
        if (range.end && d > range.end) return false;
        return true;
      }

      function filteredTickets() {
        var range = statsRange();
        return DB.list("ticketsReparation").filter(function (t) {
          if (statsFilters.type && t.materielType !== statsFilters.type) return false;
          return inRange(t, range);
        });
      }

      function refreshAll() {
        var all = filteredTickets();
        var reparationRows = all.filter(function (t) { return (t.nature || "reparation") === "reparation" && t.statut !== "annule"; });
        var controleRows = all.filter(function (t) { return t.nature === "controle"; });

        renderStatsKpis(reparationRows);
        renderChartParts(reparationRows, controleRows);
        renderChartPrio(reparationRows);
        renderChartEvo();
        renderTopMateriel(reparationRows);
        renderTopReparateurs(all.filter(function (t) { return t.statut !== "annule"; }));
      }

      function renderStatsKpis(rows) {
        var nb = rows.length;
        var coutTotal = rows.reduce(function (a, t) { return a + (Number(t.cout) || 0); }, 0);
        var coutMoyen = nb ? coutTotal / nb : 0;
        var termines = rows.filter(function (t) { return t.dateDebut && t.dateFin; });
        var dureeMoyenne = 0;
        if (termines.length) {
          var totalJours = termines.reduce(function (a, t) {
            return a + Math.max(0, Math.round((new Date(t.dateFin) - new Date(t.dateDebut)) / 86400000));
          }, 0);
          dureeMoyenne = totalJours / termines.length;
        }
        document.getElementById("statsKpiRow").innerHTML =
          kpi("wrench", "Réparations sur la période", DB.fmtNum(nb)) +
          kpi("euro", "Coût total", DB.fmtEUR(coutTotal)) +
          kpi("euro", "Coût moyen par réparation", nb ? DB.fmtEUR(coutMoyen) : "—") +
          kpi("clock", "Durée moyenne de résolution", termines.length ? dureeMoyenne.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " j" : "—");
      }

      function partLabel(key) {
        return DB.listeLabel("partiesControle", key) || "Partie supprimée";
      }

      function renderChartParts(reparationRows, controleRows) {
        var counts = {};
        reparationRows.forEach(function (t) {
          if (!t.partieConcernee) return;
          if (!counts[t.partieConcernee]) counts[t.partieConcernee] = { reparations: 0, anomalies: 0 };
          counts[t.partieConcernee].reparations++;
        });
        controleRows.forEach(function (t) {
          (t.checklist || []).forEach(function (c) {
            if (c.etat !== "probleme") return;
            if (!counts[c.key]) counts[c.key] = { reparations: 0, anomalies: 0 };
            counts[c.key].anomalies++;
          });
        });
        var keys = Object.keys(counts).sort(function (a, b) {
          return (counts[b].reparations + counts[b].anomalies) - (counts[a].reparations + counts[a].anomalies);
        }).slice(0, 8);

        var container = document.getElementById("stChartParts");
        if (!keys.length) {
          container.innerHTML = '<div class="empty-state">' + LM.icon("empty") + '<h3>Aucune donnée</h3><p>Renseignez la « Partie concernée » sur vos tickets de réparation, ou effectuez des contrôles, pour voir apparaître ce graphique.</p></div>';
          return;
        }
        LMCharts.barChart(container, {
          labels: keys.map(partLabel),
          series: [
            { name: "Réparations", data: keys.map(function (k) { return counts[k].reparations; }) },
            { name: "Anomalies détectées en contrôle", data: keys.map(function (k) { return counts[k].anomalies; }) }
          ],
          height: 260
        });
      }

      function renderChartPrio(rows) {
        var container = document.getElementById("stChartPrio");
        var counts = {};
        rows.forEach(function (t) { var k = t.priorite || "normale"; counts[k] = (counts[k] || 0) + 1; });
        var data = Object.keys(PRIORITES).map(function (k) { return { label: PRIORITES[k].label, value: counts[k] || 0 }; });
        LMCharts.donutChart(container, { data: data, height: 220 });
      }

      function renderChartEvo() {
        var container = document.getElementById("stChartEvo");
        var months = [];
        var now = new Date();
        for (var i = 11; i >= 0; i--) {
          var d = new Date(now.getFullYear(), now.getMonth() - i, 1);
          var mm = d.getMonth() + 1;
          months.push({ key: d.getFullYear() + "-" + (mm < 10 ? "0" : "") + mm, label: d.toLocaleDateString("fr-FR", { month: "short", year: "2-digit" }) });
        }
        var allTickets = DB.list("ticketsReparation").filter(function (t) { return !statsFilters.type || t.materielType === statsFilters.type; });
        var reparCounts = months.map(function (m) {
          return allTickets.filter(function (t) {
            return (t.nature || "reparation") === "reparation" && t.statut !== "annule" && (t.dateCreation || "").indexOf(m.key) === 0;
          }).length;
        });
        var controleAnomalies = months.map(function (m) {
          var count = 0;
          allTickets.filter(function (t) { return t.nature === "controle" && (t.dateCreation || "").indexOf(m.key) === 0; }).forEach(function (t) {
            (t.checklist || []).forEach(function (c) { if (c.etat === "probleme") count++; });
          });
          return count;
        });
        LMCharts.lineChart(container, {
          labels: months.map(function (m) { return m.label; }),
          series: [
            { name: "Réparations créées", data: reparCounts },
            { name: "Anomalies détectées en contrôle", data: controleAnomalies }
          ],
          height: 260
        });
      }

      function renderTopMateriel(rows) {
        var groups = {};
        rows.forEach(function (t) {
          var gid = t.materielType + "|" + t.materielId;
          if (!groups[gid]) groups[gid] = { ticket: t, count: 0, cout: 0, last: "" };
          groups[gid].count++;
          groups[gid].cout += Number(t.cout) || 0;
          if ((t.dateCreation || "") > groups[gid].last) { groups[gid].last = t.dateCreation || ""; groups[gid].ticket = t; }
        });
        var list = Object.keys(groups).map(function (k) { return groups[k]; }).sort(function (a, b) { return b.count - a.count; }).slice(0, 8);
        var tbody = document.getElementById("stTopMateriel");
        if (!list.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="4">Aucune donnée sur la période.</td></tr>'; return; }
        tbody.innerHTML = list.map(function (g) {
          return '<tr>' +
            '<td>' + LM.escapeHtml(ticketMaterielCurrentLabel(g.ticket)) + '</td>' +
            '<td class="num">' + DB.fmtNum(g.count) + '</td>' +
            '<td class="num">' + DB.fmtEUR(g.cout) + '</td>' +
            '<td class="text-sm">' + DB.fmtDate(g.last) + '</td>' +
          '</tr>';
        }).join("");
      }

      function renderTopReparateurs(rows) {
        var groups = {};
        rows.forEach(function (t) {
          var name = (t.reparateur || "").toString().trim();
          if (!name) return;
          if (!groups[name]) groups[name] = { count: 0, cout: 0 };
          groups[name].count++;
          groups[name].cout += Number(t.cout) || 0;
        });
        var names = Object.keys(groups).sort(function (a, b) { return groups[b].count - groups[a].count; }).slice(0, 8);
        var tbody = document.getElementById("stTopReparateurs");
        if (!names.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="3">Aucun réparateur renseigné sur la période.</td></tr>'; return; }
        tbody.innerHTML = names.map(function (name) {
          return '<tr>' +
            '<td>' + LM.escapeHtml(name) + '</td>' +
            '<td class="num">' + DB.fmtNum(groups[name].count) + '</td>' +
            '<td class="num">' + DB.fmtEUR(groups[name].cout) + '</td>' +
          '</tr>';
        }).join("");
      }
    }

    // ------------------------------------------------------------------
    // Formulaire de ticket (création / édition / clôture)
    // ------------------------------------------------------------------
    function itemOptions(type, selectedId) {
      var list = type === "vehicule" ? DB.list("vehicules") : DB.list("materiels");
      var opts = '<option value="">Sélectionner…</option>' + list.map(function (it) {
        var label = type === "vehicule" ? it.plaque : it.nom;
        var stateLabel = type === "vehicule" ? (VEH_STATUT_LABELS[it.statut] || it.statut) : (MAT_ETAT_LABELS[it.etat] || it.etat);
        return '<option value="' + it.id + '"' + (it.id === selectedId ? " selected" : "") + '>' + LM.escapeHtml(label) + ' — ' + stateLabel + '</option>';
      }).join("");
      return opts;
    }

    // Entrepôt actuel du matériel concerné par un ticket (pour le filtre par entrepôt du Kanban).
    function ticketEntrepotId(t) {
      var it = t.materielType === "vehicule" ? DB.get("vehicules", t.materielId) : DB.get("materiels", t.materielId);
      return it ? (it.entrepotId || "") : "";
    }

    // Un ticket est « en retard » si son échéance prévue est dépassée alors qu'il reste ouvert.
    function ticketEnRetard(t) {
      return !!t.dateEcheance && (t.statut === "nouveau" || t.statut === "en_cours") && t.dateEcheance < DB.todayISO();
    }

    // Modèles de pannes proposés en un clic à la création : quelques pannes courantes + les titres
    // les plus fréquents dans les tickets déjà saisis (ils s'enrichissent donc tout seuls).
    function faultModels() {
      var base = [
        { titre: "Crevaison / pneu à changer", partie: "roues", priorite: "normale" },
        { titre: "Freins à réviser", partie: "freins", priorite: "haute" },
        { titre: "Chaîne / transmission à régler", partie: "transmission", priorite: "normale" },
        { titre: "Éclairage défectueux", partie: "eclairage", priorite: "normale" },
        { titre: "Batterie à recharger / remplacer", partie: "batterie", priorite: "normale" },
        { titre: "Niveaux et fluides à vérifier", partie: "niveaux", priorite: "basse" }
      ];
      var seen = {}; base.forEach(function (m) { seen[DB.normalizeStr(m.titre)] = true; });
      var freq = {};
      DB.list("ticketsReparation").forEach(function (t) {
        var ti = (t.titre || "").toString().trim();
        if (!ti || (t.nature || "reparation") === "controle") return;
        var k = DB.normalizeStr(ti);
        if (seen[k]) return;
        if (!freq[k]) freq[k] = { titre: ti, partie: t.partieConcernee || "", priorite: t.priorite || "normale", n: 0 };
        freq[k].n++;
      });
      var extra = Object.keys(freq).map(function (k) { return freq[k]; }).filter(function (m) { return m.n >= 2; })
        .sort(function (a, b) { return b.n - a.n; }).slice(0, 4);
      return base.concat(extra).filter(function (m) { return !m.partie || DB.listeLabel("partiesControle", m.partie); });
    }

    // Réparateurs / ateliers déjà utilisés (suggestions de saisie).
    function repairerNames() {
      var seen = {}, out = [];
      DB.list("ticketsReparation").forEach(function (t) {
        var n = (t.reparateur || "").toString().trim();
        if (n && !seen[n.toLowerCase()]) { seen[n.toLowerCase()] = true; out.push(n); }
      });
      return out.sort(function (a, b) { return a.localeCompare(b, "fr"); });
    }
    function repairersDatalist() {
      return '<datalist id="repairersList">' + repairerNames().map(function (n) { return '<option value="' + LM.escapeHtml(n) + '"></option>'; }).join("") + '</datalist>';
    }

    // Nombre de tickets encore ouverts (à réparer / en réparation) sur un élément : sert à
    // prévenir d'un éventuel doublon lors de la création d'un nouveau ticket.
    function ticketOpenCount(type, id) {
      return DB.list("ticketsReparation").filter(function (tk) {
        return tk.materielType === type && tk.materielId === id && (tk.statut === "nouveau" || tk.statut === "en_cours") && (tk.nature || "reparation") === "reparation";
      }).length;
    }

    // Éléments sélectionnables du pop-up « Nouveau ticket » (véhicules ou autre matériel), filtrés
    // par la recherche (libellé, type/catégorie, entrepôt) et triés par libellé.
    function ticketItemsFor(type, query) {
      var isVeh = type === "vehicule";
      var q = DB.normalizeStr(query || "");
      return (isVeh ? DB.list("vehicules") : DB.list("materiels")).map(function (it) {
        var label = isVeh ? it.plaque : it.nom;
        var sub = [isVeh ? DB.listeLabel("typesVehicule", it.type) : DB.listeLabel("categoriesMateriel", it.categorie), DB.entrepotNom(it.entrepotId)].filter(Boolean).join(" · ");
        return { it: it, label: label || "", sub: sub };
      }).filter(function (x) {
        return !q || DB.normalizeStr(x.label + " " + x.sub).indexOf(q) !== -1;
      }).sort(function (a, b) { return a.label.localeCompare(b.label, "fr"); });
    }

    // Fonction (et non variable) : openTicketForm peut être appelée avant que cette ligne soit exécutée.
    function ticketStateCls(state) {
      var map = { service: "badge-success", maintenance: "badge-warning", hors_service: "badge-danger", bon: "badge-success", moyen: "badge-warning", a_remplacer: "badge-danger" };
      return map[state] || "badge-muted";
    }

    // Cartes de sélection du matériel (colonne de gauche du pop-up « Nouveau ticket ») : un clic
    // sélectionne / désélectionne un élément (sélection multiple : selectedMap = { id: true }).
    function ticketItemsHtml(type, selectedMap, query) {
      var isVeh = type === "vehicule";
      var items = ticketItemsFor(type, query);
      if (!items.length) {
        return '<div class="ticket-item-empty">' + (query ? "Aucun résultat pour cette recherche." : (isVeh ? "Aucun véhicule enregistré." : "Aucun matériel enregistré.")) + '</div>';
      }
      return items.map(function (x) {
        var it = x.it;
        var on = !!selectedMap[it.id];
        var state = isVeh ? it.statut : it.etat;
        var stateLabel = isVeh ? (VEH_STATUT_LABELS[state] || state) : (MAT_ETAT_LABELS[state] || state);
        var nOpen = ticketOpenCount(type, it.id);
        return '<button type="button" class="ticket-item' + (on ? " selected" : "") + '" data-titem="' + it.id + '" aria-pressed="' + (on ? "true" : "false") + '">' +
          '<span class="ticket-item-icon">' + LM.icon(isVeh ? "truck" : "box") + '</span>' +
          '<span class="ticket-item-body">' +
            '<span class="ticket-item-label">' + LM.escapeHtml(x.label) + '</span>' +
            '<span class="ticket-item-sub">' + LM.escapeHtml(x.sub || "—") + '</span>' +
          '</span>' +
          '<span class="ticket-item-badges">' +
            '<span class="badge ' + ticketStateCls(state) + '">' + LM.escapeHtml(stateLabel || "—") + '</span>' +
            (nOpen ? '<span class="badge badge-warning" title="Tickets déjà ouverts sur cet élément">' + nOpen + ' ouvert' + (nOpen > 1 ? "s" : "") + '</span>' : '') +
          '</span>' +
          '<span class="ticket-item-check">' + LM.icon("check") + '</span>' +
        '</button>';
      }).join("");
    }

    // Fiche de ticket propre à un élément sélectionné (colonne de droite du pop-up « Nouveau
    // ticket ») : chaque élément a ses propres titre, description, partie, priorité, statut.
    function ticketCardHtml(type, id, d) {
      var isVeh = type === "vehicule";
      var it = isVeh ? DB.get("vehicules", id) : DB.get("materiels", id);
      if (!it) return "";
      var label = isVeh ? it.plaque : it.nom;
      var sub = [isVeh ? DB.listeLabel("typesVehicule", it.type) : DB.listeLabel("categoriesMateriel", it.categorie), DB.entrepotNom(it.entrepotId)].filter(Boolean).join(" · ");
      var state = isVeh ? it.statut : it.etat;
      var stateLabel = isVeh ? (VEH_STATUT_LABELS[state] || state) : (MAT_ETAT_LABELS[state] || state);
      var nOpen = ticketOpenCount(type, id);
      return '<div class="ticket-card" data-tkey="' + type + '|' + id + '">' +
        '<div class="ticket-card-head">' +
          '<span class="ticket-item-icon">' + LM.icon(isVeh ? "truck" : "box") + '</span>' +
          '<div class="ticket-card-title"><strong>' + LM.escapeHtml(label || "") + '</strong><span>' + LM.escapeHtml(sub || "—") + '</span></div>' +
          '<span class="badge ' + ticketStateCls(state) + '">' + LM.escapeHtml(stateLabel || "—") + '</span>' +
          (nOpen ? '<span class="badge badge-warning" title="Vérifiez qu\'il ne s\'agit pas d\'un doublon">' + nOpen + ' ticket' + (nOpen > 1 ? "s" : "") + ' déjà ouvert' + (nOpen > 1 ? "s" : "") + '</span>' : '') +
          '<button type="button" class="btn btn-ghost btn-sm ticket-card-copy" data-tcopy title="Reprendre ces informations sur tous les autres tickets">Copier vers les autres</button>' +
          '<button type="button" class="btn btn-ghost btn-sm btn-icon" data-tremove title="Retirer cet élément">' + LM.icon("close") + '</button>' +
        '</div>' +
        '<div class="ticket-card-body">' +
          '<div class="ticket-models"><span class="ticket-models-label">Pannes courantes :</span>' +
            faultModels().map(function (m, i) { return '<button type="button" class="chip chip-btn" data-tmodel="' + i + '" title="Remplit le titre, la partie et la priorité">' + LM.escapeHtml(m.titre) + '</button>'; }).join("") +
          '</div>' +
          '<div class="field"><label>Titre *</label><input type="text" data-tf="titre" value="' + LM.escapeHtml(d.titre) + '" placeholder="ex : Frein arrière à réviser" /></div>' +
          '<div class="field"><label>Description</label><textarea data-tf="description">' + LM.escapeHtml(d.description) + '</textarea></div>' +
          '<div class="form-row">' +
            '<div class="field"><label>Partie concernée</label><select data-tf="partieConcernee"><option value="">Non renseignée</option>' +
              DB.listeItems("partiesControle").map(function (p) { return '<option value="' + p.key + '"' + (p.key === d.partieConcernee ? " selected" : "") + '>' + LM.escapeHtml(p.label) + '</option>'; }).join("") +
            '</select></div>' +
            '<div class="field"><label>Priorité</label><select data-tf="priorite">' +
              Object.keys(PRIORITES).map(function (k) { return '<option value="' + k + '"' + (k === d.priorite ? " selected" : "") + '>' + PRIORITES[k].label + '</option>'; }).join("") +
            '</select></div>' +
            '<div class="field"><label>Statut</label><select data-tf="statut">' +
              Object.keys(STATUT_LABELS).map(function (k) { return '<option value="' + k + '"' + (k === d.statut ? " selected" : "") + '>' + STATUT_LABELS[k] + '</option>'; }).join("") +
            '</select></div>' +
          '</div>' +
          '<div class="form-row">' +
            '<div class="field"><label>Échéance prévue</label><input type="date" data-tf="dateEcheance" value="' + LM.escapeHtml(d.dateEcheance || "") + '" /></div>' +
            '<div class="field"><label>Coût estimé (€)</label><input type="number" min="0" step="any" data-tf="coutEstime" value="' + LM.escapeHtml(d.coutEstime === undefined || d.coutEstime === null ? "" : d.coutEstime) + '" /></div>' +
            '<div class="field"><label>Réparateur</label><input type="text" list="repairersList" data-tf="reparateur" value="' + LM.escapeHtml(d.reparateur || "") + '" placeholder="Atelier / mécanicien" /></div>' +
          '</div>' +
          '<label class="checkbox-row ticket-card-check"><input type="checkbox" data-tf="immobilise"' + (d.immobilise ? " checked" : "") + ' /> ' + (isVeh ? "Immobilise le véhicule (panne bloquante)" : "Rend le matériel indisponible (panne bloquante)") + '</label>' +
        '</div>' +
      '</div>';
    }

    function openTicketForm(existing, presetItem, opts) {
      opts = opts || {};
      var isEdit = !!existing;
      var t = existing || {
        materielType: presetItem ? presetItem.type : "vehicule",
        materielId: presetItem ? presetItem.id : "",
        titre: "", description: "", priorite: "normale", immobilise: false, statut: "nouveau",
        creePar: "", dateCreation: DB.todayISO(),
        reparateur: "", dateDebut: "", dateFin: "", cout: "", compteRendu: "", partieConcernee: "",
        dateEcheance: "", coutEstime: ""
      };
      var forcedStatut = opts.forceStatut;
      var initialStatut = forcedStatut || t.statut;
      var initialDateFin = (forcedStatut === "termine" && !t.dateFin) ? DB.todayISO() : t.dateFin;

      // Onglet forcé : quand on clôture un ticket (glisser-déposer vers "Réparé"), on ouvre
      // directement sur l'onglet Suivi puisque c'est là que se trouvent les champs à compléter.
      var initialTicketTab = forcedStatut === "termine" ? "suivi" : "details";

      // Champs de détail partagés entre l'édition (onglet « Détails ») et la création (colonne
      // de droite du pop-up « Nouveau ticket »).
      var detailFieldsHtml =
      field("Titre *", "titre", t.titre, "text", true, "ex : Frein arrière à réviser") +
          '<div class="field"><label>Description</label><textarea name="description">' + LM.escapeHtml(t.description || "") + '</textarea></div>' +
          '<div class="field"><label>Partie concernée</label><select name="partieConcernee">' +
            '<option value="">Non renseignée</option>' +
            DB.listeItems("partiesControle").map(function (p) { return '<option value="' + p.key + '"' + (p.key === t.partieConcernee ? " selected" : "") + '>' + LM.escapeHtml(p.label) + '</option>'; }).join("") +
            '</select><div class="hint">Alimente l\'onglet Statistiques : quelle partie tombe le plus souvent en panne. Liste personnalisable depuis Annexes.</div></div>' +
          '<div class="form-row">' +
            '<div class="field"><label>Priorité</label><select name="priorite">' +
              Object.keys(PRIORITES).map(function (k) { return '<option value="' + k + '"' + (k === t.priorite ? " selected" : "") + '>' + PRIORITES[k].label + '</option>'; }).join("") +
            '</select></div>' +
            '<div class="field"><label>Statut</label><select name="statut">' +
              Object.keys(STATUT_LABELS).map(function (k) { return '<option value="' + k + '"' + (k === initialStatut ? " selected" : "") + '>' + STATUT_LABELS[k] + '</option>'; }).join("") +
            '</select></div>' +
          '</div>' +
          '<div class="form-row">' +
            field("Échéance prévue", "dateEcheance", t.dateEcheance, "date", false, "Date à laquelle la réparation doit être terminée") +
            field("Coût estimé (€)", "coutEstime", t.coutEstime, "number") +
          '</div>' +
          '<div class="checkbox-row" style="margin-bottom:14px;">' +
            '<input type="checkbox" name="immobilise" id="ticketImmobilise"' + (t.immobilise ? " checked" : "") + ' />' +
            '<label for="ticketImmobilise" style="margin:0;">Immobilise le véhicule / rend le matériel indisponible (panne bloquante)</label>' +
          '</div>' +
          '<div class="form-row">' +
            field("Créé par", "creePar", t.creePar, "text") +
            field("Date de création", "dateCreation", t.dateCreation, "date") +
          '</div>';

      // Nouveau ticket : pop-up scindé en deux — à gauche le matériel (liste avec recherche, sélection
      // multiple : un clic sur un élément l'ajoute / le retire), à droite uniquement les éléments
      // sélectionnés, chacun avec SA PROPRE fiche de ticket (un ticket est créé par élément). Pas
      // d'onglet « Suivi de la réparation » à la création : il n'apparaît qu'en ouvrant un ticket existant.
      var newTicketBodyHtml =
        '<form id="ticketForm" novalidate>' + repairersDatalist() +
          '<div class="ticket-split">' +
            '<aside class="ticket-side">' +
              '<div class="ticket-pane-title"><span class="ticket-step">1</span><div><strong>Matériel concerné</strong><span class="ticket-pane-sub">Cliquez sur un ou plusieurs éléments : chacun aura son propre ticket.</span></div></div>' +
              '<div class="ticket-seg" role="tablist">' +
                '<button type="button" class="ticket-seg-btn" data-ttype="vehicule">' + LM.icon("truck") + ' Véhicules <span class="ticket-seg-n" id="ticketCountVeh"></span></button>' +
                '<button type="button" class="ticket-seg-btn" data-ttype="materiel">' + LM.icon("box") + ' Autre matériel <span class="ticket-seg-n" id="ticketCountMat"></span></button>' +
              '</div>' +
              '<input type="search" id="ticketItemSearch" class="ticket-search" placeholder="Rechercher un élément…" autocomplete="off" />' +
              '<div class="ticket-side-tools"><button type="button" class="text-link" id="ticketSelAll">Tout sélectionner</button><span class="ticket-sel-count" id="ticketSelCount"></span><button type="button" class="text-link" id="ticketSelNone">Tout effacer</button></div>' +
              '<div class="ticket-item-list" id="ticketItemList"></div>' +
            '</aside>' +
            '<section class="ticket-main">' +
              '<div class="ticket-pane-title"><span class="ticket-step">2</span><div><strong>Tickets à créer</strong><span class="ticket-pane-sub" id="ticketMainSub"></span></div></div>' +
              '<div class="ticket-common">' +
                '<div class="form-row">' +
                  field("Créé par", "creePar", t.creePar, "text") +
                  field("Date de création", "dateCreation", t.dateCreation, "date") +
                '</div>' +
                '<div class="hint">Ces deux informations s\'appliquent à tous les tickets ci-dessous.</div>' +
              '</div>' +
              '<div class="ticket-cards" id="ticketCards"></div>' +
              '<div class="ticket-cards-empty" id="ticketCardsEmpty">' + LM.icon("wrench") + '<div><strong>Aucun élément sélectionné.</strong><span>Cliquez sur un véhicule ou un matériel dans la liste de gauche : sa fiche de ticket apparaîtra ici.</span></div></div>' +
            '</section>' +
          '</div>' +
        '</form>';

      var refSuffix = isEdit ? " (" + DB.fmtTicketRef(t.ticketNumber) + ")" : "";
      LM.openModal({
        title: forcedStatut === "termine" ? "Clôturer le ticket — " + LM.escapeHtml(t.titre || "") + refSuffix : (isEdit ? "Modifier le ticket" + refSuffix : "Nouveau ticket de réparation"),
        wide: true,
        bodyHtml: !isEdit ? newTicketBodyHtml :
          '<div class="tabs">' +
            '<button type="button" class="tab-btn' + (initialTicketTab === "details" ? " active" : "") + '" data-ttab="details">Détails</button>' +
            '<button type="button" class="tab-btn' + (initialTicketTab === "suivi" ? " active" : "") + '" data-ttab="suivi">Suivi de la réparation</button>' +
          '</div>' +
          '<form id="ticketForm">' +
            '<div class="tab-panel' + (initialTicketTab === "details" ? " active" : "") + '" data-tpanel="details">' +
              '<p class="text-sm"><strong>Matériel concerné :</strong> ' + LM.escapeHtml(ticketMaterielCurrentLabel(t)) + ' <span class="text-faint">(non modifiable)</span>' +
                ' &nbsp;·&nbsp; <strong>Référence :</strong> <span class="badge badge-muted">' + LM.escapeHtml(DB.fmtTicketRef(t.ticketNumber)) + '</span></p>' +
              detailFieldsHtml +
            '</div>' +
            '<div class="tab-panel' + (initialTicketTab === "suivi" ? " active" : "") + '" data-tpanel="suivi">' +
              repairersDatalist() +
              '<div class="form-row">' +
                field("Réparateur", "reparateur", t.reparateur, "text", false, "Nom du réparateur ou de l'atelier") +
                field("Date de début", "dateDebut", t.dateDebut, "date") +
              '</div>' +
              '<div class="form-row">' +
                field("Date de fin", "dateFin", initialDateFin, "date") +
                field("Coût (€)", "cout", t.cout, "number") +
              '</div>' +
              '<div class="field"><label>Compte-rendu de réparation</label><textarea name="compteRendu">' + LM.escapeHtml(t.compteRendu || "") + '</textarea></div>' +
            '</div>' +
          '</form>',
        footerHtml:
          '<button class="btn btn-secondary" id="cancelBtn">Annuler</button>' +
          (isEdit ? '<button class="btn btn-danger" id="deleteBtn">Supprimer ce ticket</button>' : '') +
          '<button class="btn btn-primary" id="saveBtn">' + (forcedStatut === "termine" ? "Clôturer le ticket" : (isEdit ? "Enregistrer" : "Créer le ticket")) + '</button>',
        onMount: function (modal) {
          var repIn = modal.querySelector('input[name="reparateur"]');
          if (repIn) repIn.setAttribute("list", "repairersList");
          modal.querySelectorAll("[data-ttab]").forEach(function (tabBtn) {
            tabBtn.addEventListener("click", function () {
              var key = tabBtn.getAttribute("data-ttab");
              modal.querySelectorAll("[data-ttab]").forEach(function (b) { b.classList.toggle("active", b === tabBtn); });
              modal.querySelectorAll("[data-tpanel]").forEach(function (p) { p.classList.toggle("active", p.getAttribute("data-tpanel") === key); });
            });
          });
          var saveNewTickets = null;
          if (!isEdit) {
            modal.classList.add("modal-split");
            // État du pop-up de création : éléments sélectionnés (dans l'ordre des clics, tous types
            // confondus) et brouillon de ticket propre à chacun.
            var curType = t.materielType, curQ = "";
            var sel = [];            // [{ type, id, key }]
            var selMap = { vehicule: {}, materiel: {} };
            var drafts = {};         // key -> { titre, description, partieConcernee, priorite, statut, immobilise }
            var listEl = modal.querySelector("#ticketItemList");
            var cardsEl = modal.querySelector("#ticketCards");
            var emptyEl = modal.querySelector("#ticketCardsEmpty");
            var saveBtnEl = modal.querySelector("#saveBtn");
            var DRAFT_FIELDS = ["titre", "description", "partieConcernee", "priorite", "statut", "immobilise", "dateEcheance", "coutEstime", "reparateur"];

            var newDraft = function () { return { titre: "", description: "", partieConcernee: "", priorite: "normale", statut: "nouveau", immobilise: false, dateEcheance: "", coutEstime: "", reparateur: "" }; };
            var cardFor = function (key) {
              var cards = cardsEl.querySelectorAll(".ticket-card");
              for (var i = 0; i < cards.length; i++) { if (cards[i].getAttribute("data-tkey") === key) return cards[i]; }
              return null;
            };
            // Recopie ce qui est saisi dans les fiches vers drafts (à appeler avant toute lecture).
            var syncDrafts = function () {
              sel.forEach(function (s) {
                var card = cardFor(s.key);
                if (!card) return;
                var d = drafts[s.key];
                DRAFT_FIELDS.forEach(function (f) {
                  var el = card.querySelector('[data-tf="' + f + '"]');
                  if (el) d[f] = f === "immobilise" ? el.checked : el.value;
                });
              });
            };
            var writeDraftToCard = function (key) {
              var card = cardFor(key), d = drafts[key];
              if (!card || !d) return;
              DRAFT_FIELDS.forEach(function (f) {
                var el = card.querySelector('[data-tf="' + f + '"]');
                if (!el) return;
                if (f === "immobilise") el.checked = !!d[f]; else el.value = d[f];
              });
            };
            var refreshMeta = function () {
              var nVeh = sel.filter(function (s) { return s.type === "vehicule"; }).length;
              var nMat = sel.length - nVeh;
              modal.querySelector("#ticketCountVeh").innerHTML = DB.list("vehicules").length + (nVeh ? ' <span class="ticket-seg-sel">' + nVeh + ' ✓</span>' : "");
              modal.querySelector("#ticketCountMat").innerHTML = DB.list("materiels").length + (nMat ? ' <span class="ticket-seg-sel">' + nMat + ' ✓</span>' : "");
              modal.querySelector("#ticketSelCount").textContent = sel.length ? sel.length + " sélectionné" + (sel.length > 1 ? "s" : "") : "Aucune sélection";
              modal.querySelector("#ticketMainSub").textContent = sel.length > 1 ? "Chaque élément a sa propre fiche : un ticket sera créé pour chacun." : "Décrivez le problème pour le suivre dans le Kanban.";
              emptyEl.style.display = sel.length ? "none" : "";
              cardsEl.classList.toggle("multi", sel.length > 1);
              saveBtnEl.disabled = !sel.length;
              saveBtnEl.textContent = sel.length > 1 ? "Créer les " + sel.length + " tickets" : "Créer le ticket";
            };
            var paintList = function () {
              var st = listEl.scrollTop;
              listEl.innerHTML = ticketItemsHtml(curType, selMap[curType], curQ);
              listEl.scrollTop = st;
              listEl.querySelectorAll("[data-titem]").forEach(function (btn) {
                btn.addEventListener("click", function () {
                  var id = btn.getAttribute("data-titem");
                  if (selMap[curType][id]) removeSel(curType, id); else addSel(curType, id);
                  paintList();
                });
              });
            };
            var addSel = function (type, id) {
              if (selMap[type][id]) return;
              var key = type + "|" + id;
              selMap[type][id] = true;
              sel.push({ type: type, id: id, key: key });
              drafts[key] = newDraft();
              var wrap = document.createElement("div");
              wrap.innerHTML = ticketCardHtml(type, id, drafts[key]);
              var card = wrap.firstChild;
              if (!card) return;
              card.classList.add("ticket-card-new");
              cardsEl.appendChild(card);
              refreshMeta();
            };
            var removeSel = function (type, id) {
              var key = type + "|" + id;
              delete selMap[type][id];
              sel = sel.filter(function (s) { return s.key !== key; });
              delete drafts[key];
              var card = cardFor(key);
              if (card && card.parentNode) card.parentNode.removeChild(card);
              refreshMeta();
            };

            // Actions portées par les fiches (délégation) : retirer l'élément, copier vers les autres.
            cardsEl.addEventListener("click", function (e) {
              var card = e.target.closest ? e.target.closest(".ticket-card") : null;
              if (!card) return;
              var key = card.getAttribute("data-tkey");
              var parts = key.split("|");
              var modelBtn = e.target.closest("[data-tmodel]");
              if (modelBtn) {
                var mdl = faultModels()[Number(modelBtn.getAttribute("data-tmodel"))];
                if (mdl) {
                  syncDrafts();
                  var dr = drafts[key];
                  dr.titre = mdl.titre;
                  if (mdl.partie) dr.partieConcernee = mdl.partie;
                  if (mdl.priorite) dr.priorite = mdl.priorite;
                  writeDraftToCard(key);
                  card.classList.remove("ticket-card-error");
                  var tiEl = card.querySelector('[data-tf="titre"]'); if (tiEl) tiEl.focus();
                }
                return;
              }
              if (e.target.closest("[data-tremove]")) {
                removeSel(parts[0], parts[1]);
                paintList();
              } else if (e.target.closest("[data-tcopy]")) {
                syncDrafts();
                var src = drafts[key];
                sel.forEach(function (s) {
                  if (s.key === key) return;
                  drafts[s.key] = Object.assign({}, src);
                  writeDraftToCard(s.key);
                });
                LM.toast("Informations reprises sur les " + (sel.length - 1) + " autre(s) ticket(s).", "success");
              }
            });
            cardsEl.addEventListener("input", function (e) {
              var card = e.target.closest ? e.target.closest(".ticket-card") : null;
              if (card) card.classList.remove("ticket-card-error");
            });

            modal.querySelectorAll("[data-ttype]").forEach(function (b) {
              b.addEventListener("click", function () {
                curType = b.getAttribute("data-ttype");
                modal.querySelectorAll("[data-ttype]").forEach(function (x) { x.classList.toggle("active", x === b); });
                paintList();
              });
            });
            modal.querySelector("#ticketItemSearch").addEventListener("input", function (e) { curQ = e.target.value; paintList(); });
            modal.querySelector("#ticketSelAll").addEventListener("click", function () {
              ticketItemsFor(curType, curQ).forEach(function (x) { addSel(curType, x.it.id); });
              paintList();
            });
            modal.querySelector("#ticketSelNone").addEventListener("click", function () {
              sel.slice().forEach(function (s) { removeSel(s.type, s.id); });
              paintList();
            });

            // Création : un ticket par élément sélectionné, avec les informations de sa propre fiche.
            saveNewTickets = function () {
              syncDrafts();
              if (!sel.length) { LM.toast("Merci de sélectionner au moins un véhicule ou un matériel.", "danger"); return; }
              var missing = sel.filter(function (s) { return !(drafts[s.key].titre || "").toString().trim(); });
              cardsEl.querySelectorAll(".ticket-card").forEach(function (c) { c.classList.remove("ticket-card-error"); });
              if (missing.length) {
                missing.forEach(function (s) { var c = cardFor(s.key); if (c) c.classList.add("ticket-card-error"); });
                var firstCard = cardFor(missing[0].key);
                if (firstCard) {
                  if (firstCard.scrollIntoView) firstCard.scrollIntoView({ block: "center", behavior: "smooth" });
                  var ti = firstCard.querySelector('[data-tf="titre"]');
                  if (ti) ti.focus();
                }
                LM.toast(missing.length > 1 ? "Le titre est obligatoire : " + missing.length + " tickets n'en ont pas encore." : "Le titre est obligatoire.", "danger");
                return;
              }
              var fd = new FormData(modal.querySelector("#ticketForm"));
              var creePar = (fd.get("creePar") || "").toString().trim();
              var dateCreation = fd.get("dateCreation") || DB.todayISO();
              var partieLabelPour = function (v) { return v ? (DB.listeLabel("partiesControle", v) || v) : ""; };
              sel.forEach(function (s) {
                var d = drafts[s.key];
                var titre = d.titre.toString().trim();
                var payload = {
                  materielType: s.type, materielId: s.id,
                  materielLabel: DB.materielLabel(s.type, s.id) || "",
                  titre: titre,
                  description: (d.description || "").toString().trim(),
                  priorite: d.priorite,
                  statut: d.statut,
                  immobilise: !!d.immobilise,
                  creePar: creePar,
                  dateCreation: dateCreation,
                  reparateur: (d.reparateur || "").toString().trim(), dateDebut: "", dateFin: "", cout: "", compteRendu: "",
                  dateEcheance: d.dateEcheance || "",
                  coutEstime: (d.coutEstime === "" || d.coutEstime === undefined || d.coutEstime === null) ? "" : (Number(d.coutEstime) || 0),
                  partieConcernee: d.partieConcernee || ""
                };
                payload.ticketNumber = DB.nextTicketNumber();
                DB.add("ticketsReparation", payload);
                DB.logHistorique("Réparations", "ajout", "Ajout ticket : " + titre + (payload.partieConcernee ? " (" + partieLabelPour(payload.partieConcernee) + ")" : ""));
                DB.recalcEtatMateriel(s.type, s.id);
              });
              if (sel.length === 1) {
                var s0 = sel[0];
                var etatMsg = s0.type === "vehicule" ?
                  (VEH_STATUT_LABELS[(DB.get("vehicules", s0.id) || {}).statut] || "") :
                  (MAT_ETAT_LABELS[(DB.get("materiels", s0.id) || {}).etat] || "");
                LM.toast("Ticket enregistré." + (etatMsg ? " État actuel : " + etatMsg + "." : ""), "success");
              } else {
                LM.toast(sel.length + " tickets créés (un par élément sélectionné).", "success");
              }
              LM.closeModal();
              render(content);
            };

            // Élément pré-sélectionné (ex : bouton « Créer un ticket » depuis la fiche d'un véhicule).
            modal.querySelectorAll("[data-ttype]").forEach(function (x) { x.classList.toggle("active", x.getAttribute("data-ttype") === curType); });
            if (t.materielId) addSel(t.materielType, t.materielId);
            refreshMeta();
            paintList();
          }
          modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
          if (isEdit) {
            modal.querySelector("#deleteBtn").addEventListener("click", function () {
              LM.confirmDialog("Supprimer définitivement ce ticket ?", function () {
                DB.remove("ticketsReparation", t.id);
                DB.recalcEtatMateriel(t.materielType, t.materielId);
                DB.logHistorique("Réparations", "suppression", "Suppression ticket : " + t.titre);
                LM.toast("Ticket supprimé.", "success");
                LM.closeModal();
                render(content);
              });
            });
          }
          modal.querySelector("#saveBtn").addEventListener("click", function () {
            if (!isEdit) { saveNewTickets(); return; }
            var form = modal.querySelector("#ticketForm");
            var fd = new FormData(form);
            var titre = (fd.get("titre") || "").toString().trim();
            var materielType = isEdit ? t.materielType : fd.get("materielType");
            var materielId = isEdit ? t.materielId : (fd.get("materielId") || "");
            if (!titre) { LM.toast("Le titre est obligatoire.", "danger"); return; }
            if (!isEdit && !materielId) { LM.toast("Merci de sélectionner le véhicule ou le matériel concerné.", "danger"); return; }
            var coutRaw = (fd.get("cout") || "").toString().trim();
            var payload = {
              materielType: materielType, materielId: materielId,
              materielLabel: DB.materielLabel(materielType, materielId) || (isEdit ? t.materielLabel : ""),
              titre: titre,
              description: (fd.get("description") || "").toString().trim(),
              priorite: fd.get("priorite"),
              statut: fd.get("statut"),
              immobilise: fd.get("immobilise") === "on",
              creePar: (fd.get("creePar") || "").toString().trim(),
              dateCreation: fd.get("dateCreation") || DB.todayISO(),
              reparateur: (fd.get("reparateur") || "").toString().trim(),
              dateDebut: fd.get("dateDebut") || "",
              dateFin: fd.get("dateFin") || "",
              cout: coutRaw === "" ? "" : (Number(coutRaw) || 0),
              compteRendu: (fd.get("compteRendu") || "").toString().trim(),
              dateEcheance: fd.get("dateEcheance") || "",
              coutEstime: (fd.get("coutEstime") || "").toString().trim() === "" ? "" : (Number(fd.get("coutEstime")) || 0),
              partieConcernee: fd.get("partieConcernee") || ""
            };
            // Résout la clé de la partie concernée en libellé lisible pour le journal d'activité
            // (summarizeFieldChanges compare les valeurs brutes, mais un libellé se lit mieux qu'une clé).
            var partieLabelPour = function (v) { return v ? (DB.listeLabel("partiesControle", v) || v) : ""; };
            var payloadPourLog = Object.assign({}, payload, { partieConcernee: partieLabelPour(payload.partieConcernee) });
            var beforePourLog = isEdit ? Object.assign({}, t, { partieConcernee: partieLabelPour(t.partieConcernee) }) : null;
            if (isEdit) {
              DB.update("ticketsReparation", t.id, payload);
              var changes = DB.summarizeFieldChanges(beforePourLog, payloadPourLog, { titre: "Titre", priorite: "Priorité", statut: "Statut", reparateur: "Réparateur", cout: "Coût", coutEstime: "Coût estimé", dateEcheance: "Échéance", partieConcernee: "Partie concernée" });
              DB.logHistorique("Réparations", "modification", "Modification ticket : " + titre + (changes ? " -> " + changes : ""));
            } else {
              payload.ticketNumber = DB.nextTicketNumber();
              DB.add("ticketsReparation", payload);
              DB.logHistorique("Réparations", "ajout", "Ajout ticket : " + titre + (payload.partieConcernee ? " (" + partieLabelPour(payload.partieConcernee) + ")" : ""));
            }
            DB.recalcEtatMateriel(materielType, materielId);

            var etatMsg = materielType === "vehicule" ?
              (VEH_STATUT_LABELS[(DB.get("vehicules", materielId) || {}).statut] || "") :
              (MAT_ETAT_LABELS[(DB.get("materiels", materielId) || {}).etat] || "");
            LM.toast("Ticket enregistré." + (etatMsg ? " État actuel : " + etatMsg + "." : ""), "success");
            LM.closeModal();
            render(content);
          });
        }
      });
    }

    // ------------------------------------------------------------------
    // Contrôle général d'un véhicule (check-list), sans demande de réparation préalable.
    // Le statut et la priorité du ticket sont déduits automatiquement de l'état des parties
    // contrôlées : dès qu'une anomalie ("Problème détecté") est cochée, le ticket redevient
    // actif ("À réparer") pour être suivi comme une réparation classique.
    // ------------------------------------------------------------------
    function openControleForm(existing, presetVehiculeId) {
      var isEdit = !!existing;
      var t = existing || {
        materielType: "vehicule", materielId: presetVehiculeId || "",
        nature: "controle",
        titre: "Contrôle général", description: "", priorite: "basse", immobilise: false, statut: "termine",
        creePar: "", dateCreation: DB.todayISO(),
        reparateur: "", dateDebut: DB.todayISO(), dateFin: DB.todayISO(), cout: "", compteRendu: "",
        checklist: []
      };
      var parts = DB.listeItems("partiesControle");
      var existingChecklist = t.checklist || [];
      function findChecklistItem(key) { return existingChecklist.find(function (c) { return c.key === key; }); }

      var refSuffix = isEdit ? " (" + DB.fmtTicketRef(t.ticketNumber) + ")" : "";

      var checklistHtml = !parts.length ?
        '<div class="pr-empty" style="background:var(--color-surface-alt);border:1px dashed var(--color-border-strong);border-radius:10px;padding:16px;text-align:center;color:var(--color-text-faint);font-size:0.85rem;">' +
          'Aucune partie définie pour le moment — ajoutez-en depuis la page <strong>Annexes</strong>.' +
        '</div>' :
        '<div class="grid grid-2">' +
          parts.map(function (p) {
            var existingItem = findChecklistItem(p.key);
            var checked = !!existingItem;
            var etat = existingItem ? existingItem.etat : "ras";
            var remarque = existingItem ? (existingItem.remarque || "") : "";
            var etatCls = etat === "surveiller" ? " cl-etat-surveiller" : (etat === "probleme" ? " cl-etat-probleme" : "");
            return '<div class="checklist-item' + etatCls + '">' +
              '<label class="checkbox-row"><input type="checkbox" class="cl-check" data-key="' + p.key + '" data-label="' + LM.escapeHtml(p.label) + '"' + (checked ? " checked" : "") + ' /> ' + LM.escapeHtml(p.label) + '</label>' +
              '<div class="checklist-item-detail' + (checked ? " open" : "") + '">' +
                '<select class="cl-etat">' +
                  '<option value="ras"' + (etat === "ras" ? " selected" : "") + '>RAS — bon état</option>' +
                  '<option value="surveiller"' + (etat === "surveiller" ? " selected" : "") + '>À surveiller</option>' +
                  '<option value="probleme"' + (etat === "probleme" ? " selected" : "") + '>Problème détecté</option>' +
                '</select>' +
                '<input type="text" class="cl-remarque" placeholder="Remarque (optionnel)" value="' + LM.escapeHtml(remarque) + '" />' +
              '</div>' +
            '</div>';
          }).join("") +
        '</div>';

      LM.openModal({
        title: (isEdit ? "Modifier le contrôle" : "Nouveau contrôle général") + refSuffix,
        wide: true,
        bodyHtml:
          '<form id="controleForm">' +
            (isEdit ?
              '<p class="text-sm"><strong>Véhicule :</strong> ' + LM.escapeHtml(ticketMaterielCurrentLabel(t)) + ' <span class="text-faint">(non modifiable)</span>' +
                ' &nbsp;·&nbsp; <strong>Référence :</strong> <span class="badge badge-accent">' + LM.escapeHtml(DB.fmtTicketRef(t.ticketNumber)) + '</span></p>' :
              '<div class="field"><label>Véhicule concerné *</label><select name="materielId" id="controleVeh" required>' + itemOptions("vehicule", t.materielId) + '</select></div>'
            ) +
            field("Titre", "titre", t.titre, "text", false, "ex : Contrôle général, révision hebdomadaire…") +
            '<div class="form-row">' +
              field("Contrôlé par", "reparateur", t.reparateur, "text", false, "Nom du réparateur / mécanicien") +
              field("Date du contrôle", "dateCreation", t.dateCreation, "date") +
            '</div>' +
            '<div class="field">' +
              '<label>Parties contrôlées</label>' +
              '<p class="text-sm text-faint" style="margin:0 0 10px;">Cochez chaque partie inspectée puis précisez son état. Les parties proposées se gèrent depuis la page Annexes.</p>' +
              checklistHtml +
            '</div>' +
            '<div class="checkbox-row" style="margin:16px 0 14px;">' +
              '<input type="checkbox" name="immobilise" id="controleImmobilise"' + (t.immobilise ? " checked" : "") + ' />' +
              '<label for="controleImmobilise" style="margin:0;">Immobiliser le véhicule suite à ce contrôle</label>' +
            '</div>' +
            field("Coût (€)", "cout", t.cout, "number", false, "Pièces déjà remplacées lors du contrôle, si applicable") +
            '<div class="field"><label>Observations générales</label><textarea name="compteRendu">' + LM.escapeHtml(t.compteRendu || "") + '</textarea></div>' +
            '<p class="hint">Le statut du ticket (« À réparer » ou « Réparé ») est calculé automatiquement selon les anomalies cochées ci-dessus.</p>' +
          '</form>',
        footerHtml:
          '<button class="btn btn-secondary" id="cancelBtn">Annuler</button>' +
          (isEdit ? '<button class="btn btn-danger" id="deleteBtn">Supprimer ce contrôle</button>' : '') +
          '<button class="btn btn-primary" id="saveBtn">' + (isEdit ? "Enregistrer" : "Enregistrer le contrôle") + '</button>',
        onMount: function (modal) {
          modal.querySelectorAll(".cl-check").forEach(function (cb) {
            cb.addEventListener("change", function () {
              var item = cb.closest(".checklist-item");
              item.querySelector(".checklist-item-detail").classList.toggle("open", cb.checked);
            });
          });
          modal.querySelectorAll(".cl-etat").forEach(function (sel) {
            sel.addEventListener("change", function () {
              var item = sel.closest(".checklist-item");
              item.classList.remove("cl-etat-surveiller", "cl-etat-probleme");
              if (sel.value === "surveiller") item.classList.add("cl-etat-surveiller");
              if (sel.value === "probleme") item.classList.add("cl-etat-probleme");
            });
          });
          modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
          if (isEdit) {
            modal.querySelector("#deleteBtn").addEventListener("click", function () {
              LM.confirmDialog("Supprimer définitivement ce contrôle ?", function () {
                DB.remove("ticketsReparation", t.id);
                DB.recalcEtatMateriel(t.materielType, t.materielId);
                DB.logHistorique("Réparations", "suppression", "Suppression contrôle : " + t.titre);
                LM.toast("Contrôle supprimé.", "success");
                LM.closeModal();
                render(content);
              });
            });
          }
          modal.querySelector("#saveBtn").addEventListener("click", function () {
            var form = modal.querySelector("#controleForm");
            var fd = new FormData(form);
            var vehiculeId = isEdit ? t.materielId : (fd.get("materielId") || "");
            if (!vehiculeId) { LM.toast("Merci de sélectionner le véhicule concerné.", "danger"); return; }

            var checklist = [];
            modal.querySelectorAll(".checklist-item").forEach(function (item) {
              var cb = item.querySelector(".cl-check");
              if (!cb || !cb.checked) return;
              checklist.push({
                key: cb.getAttribute("data-key"),
                label: cb.getAttribute("data-label"),
                etat: item.querySelector(".cl-etat").value,
                remarque: item.querySelector(".cl-remarque").value.trim()
              });
            });
            if (!checklist.length) { LM.toast("Cochez au moins une partie contrôlée.", "danger"); return; }

            var hasProbleme = checklist.some(function (c) { return c.etat === "probleme"; });
            var hasSurveiller = checklist.some(function (c) { return c.etat === "surveiller"; });
            var computedStatut = hasProbleme ? "nouveau" : "termine";
            var computedPriorite = hasProbleme ? "haute" : (hasSurveiller ? "normale" : "basse");

            var titre = (fd.get("titre") || "").toString().trim() || "Contrôle général";
            var dateControle = fd.get("dateCreation") || DB.todayISO();
            var coutRaw = (fd.get("cout") || "").toString().trim();

            var payload = {
              materielType: "vehicule", materielId: vehiculeId,
              materielLabel: DB.materielLabel("vehicule", vehiculeId) || (isEdit ? t.materielLabel : ""),
              nature: "controle",
              titre: titre,
              description: "",
              priorite: computedPriorite,
              statut: computedStatut,
              immobilise: fd.get("immobilise") === "on",
              creePar: "",
              dateCreation: dateControle,
              reparateur: (fd.get("reparateur") || "").toString().trim(),
              dateDebut: dateControle,
              dateFin: computedStatut === "termine" ? dateControle : "",
              cout: coutRaw === "" ? "" : (Number(coutRaw) || 0),
              compteRendu: (fd.get("compteRendu") || "").toString().trim(),
              checklist: checklist
            };
            if (isEdit) {
              DB.update("ticketsReparation", t.id, payload);
              DB.logHistorique("Réparations", "modification", "Modification contrôle : " + titre + (hasProbleme ? " (anomalie détectée)" : " (RAS)"));
            } else {
              payload.ticketNumber = DB.nextTicketNumber();
              DB.add("ticketsReparation", payload);
              DB.logHistorique("Réparations", "ajout", "Ajout contrôle : " + titre + (hasProbleme ? " (anomalie détectée)" : " (RAS)"));
            }
            DB.recalcEtatMateriel("vehicule", vehiculeId);

            LM.toast(
              "Contrôle enregistré." + (hasProbleme ? " Anomalie(s) détectée(s) : le ticket est repassé « À réparer »." : " Aucune anomalie : contrôle clos."),
              hasProbleme ? undefined : "success"
            );
            LM.closeModal();
            render(content);
          });
        }
      });
    }
  }

  // Libellé du matériel affiché sur un ticket : on retombe sur le libellé mémorisé à la
  // création du ticket si le véhicule/matériel d'origine a depuis été supprimé.
  function ticketMaterielCurrentLabel(t) {
    return DB.materielLabel(t.materielType, t.materielId) || t.materielLabel || "Élément supprimé";
  }

  // ------------------------------------------------------------------
  // Export PDF de l'historique complet des tickets, avec choix de la période
  // et des statuts à inclure dans une pop-up.
  // ------------------------------------------------------------------
  function openExportPdfModal() {
    var statutsAll = Object.keys(STATUT_LABELS);
    var naturesAll = Object.keys(NATURE_LABELS);
    var vehiculesAll = DB.list("vehicules");
    var materielsAll = DB.list("materiels");
    var materielOptionsCount = vehiculesAll.length + materielsAll.length;
    LM.openModal({
      title: "Exporter l'historique des réparations en PDF",
      wide: true,
      bodyHtml:
        '<p class="text-sm text-faint" style="margin-top:0;">Générez un rapport PDF au design professionnel de l\'historique des tickets, filtré par période, véhicule/matériel, nature et statut.</p>' +
        '<div class="form-row">' +
          '<div class="field"><label>Du</label><input type="date" id="pdfDateStart" /></div>' +
          '<div class="field"><label>Au</label><input type="date" id="pdfDateEnd" /></div>' +
          '<div class="field"><label>Trier par date de création</label><select id="pdfOrder">' +
            '<option value="asc">Du plus ancien au plus récent</option>' +
            '<option value="desc">Du plus récent au plus ancien</option>' +
          '</select></div>' +
        '</div>' +
        (materielOptionsCount ?
          '<div class="field"><label>Véhicules / matériel à inclure</label><select id="pdfMateriel" multiple size="6">' +
            (vehiculesAll.length ? '<optgroup label="Véhicules">' +
              vehiculesAll.map(function (v) { return '<option value="vehicule:' + v.id + '" selected>' + LM.escapeHtml(v.plaque) + '</option>'; }).join("") +
            '</optgroup>' : '') +
            (materielsAll.length ? '<optgroup label="Autre matériel">' +
              materielsAll.map(function (m) { return '<option value="materiel:' + m.id + '" selected>' + LM.escapeHtml(m.nom) + '</option>'; }).join("") +
            '</optgroup>' : '') +
          '</select><div class="hint">Tous sélectionnés par défaut. Maintenez Ctrl (Cmd sur Mac) enfoncé pour n\'en garder que certains, ou cliquez sur un seul élément pour ne garder que celui-ci.</div></div>' : '') +
        '<div class="field"><label>Nature à inclure</label>' +
          naturesAll.map(function (k) {
            return '<label class="checkbox-row" style="margin-bottom:8px;"><input type="checkbox" data-pdfnature="' + k + '" checked /> ' + NATURE_LABELS[k] + '</label>';
          }).join("") +
        '</div>' +
        '<div class="field"><label>Statuts à inclure</label>' +
          statutsAll.map(function (k) {
            return '<label class="checkbox-row" style="margin-bottom:8px;"><input type="checkbox" data-pdfstatut="' + k + '" checked /> ' + STATUT_LABELS[k] + '</label>';
          }).join("") +
        '</div>' +
        '<p class="hint">Laissez les dates vides pour inclure tout l\'historique (basé sur la date de création du ticket).</p>',
      footerHtml:
        '<button class="btn btn-secondary" id="pdfCancel">Annuler</button>' +
        '<button class="btn btn-pdf" id="pdfGo">' + LM.icon("file") + ' Générer le PDF</button>',
      onMount: function (modal) {
        modal.querySelector("#pdfCancel").addEventListener("click", LM.closeModal);
        modal.querySelector("#pdfGo").addEventListener("click", function () {
          var start = modal.querySelector("#pdfDateStart").value || "";
          var end = modal.querySelector("#pdfDateEnd").value || "";
          if (start && end && start > end) { LM.toast("La date de début doit précéder la date de fin.", "danger"); return; }
          var order = modal.querySelector("#pdfOrder").value;
          var statuts = Array.prototype.slice.call(modal.querySelectorAll("[data-pdfstatut]"))
            .filter(function (cb) { return cb.checked; })
            .map(function (cb) { return cb.getAttribute("data-pdfstatut"); });
          if (!statuts.length) { LM.toast("Sélectionnez au moins un statut à inclure.", "danger"); return; }
          var natures = Array.prototype.slice.call(modal.querySelectorAll("[data-pdfnature]"))
            .filter(function (cb) { return cb.checked; })
            .map(function (cb) { return cb.getAttribute("data-pdfnature"); });
          if (!natures.length) { LM.toast("Sélectionnez au moins une nature de ticket à inclure.", "danger"); return; }

          var materielSelect = modal.querySelector("#pdfMateriel");
          var materielSet = null, materielCount = materielOptionsCount, materielLabels = [];
          if (materielSelect) {
            var selectedOpts = Array.prototype.slice.call(materielSelect.selectedOptions);
            if (!selectedOpts.length) { LM.toast("Sélectionnez au moins un véhicule ou matériel.", "danger"); return; }
            materielCount = selectedOpts.length;
            materielSet = {};
            selectedOpts.forEach(function (o) { materielSet[o.value] = true; materielLabels.push(o.textContent); });
          }

          var tickets = DB.list("ticketsReparation").filter(function (t) {
            if (statuts.indexOf(t.statut) === -1) return false;
            if (natures.indexOf(t.nature || "reparation") === -1) return false;
            if (materielSet && !materielSet[t.materielType + ":" + t.materielId]) return false;
            if (start && (t.dateCreation || "") < start) return false;
            if (end && (t.dateCreation || "") > end) return false;
            return true;
          }).sort(function (a, b) {
            var cmp = (a.dateCreation || "").localeCompare(b.dateCreation || "");
            return order === "desc" ? -cmp : cmp;
          });
          LM.closeModal();
          exportTicketsPdf(tickets, {
            start: start, end: end, order: order,
            statuts: statuts, statutsAll: statutsAll, natures: natures, naturesAll: naturesAll,
            materielCount: materielCount, materielTotal: materielOptionsCount, materielLabels: materielLabels
          });
        });
      }
    });
  }

  function exportTicketsPdf(tickets, filters) {
    var statutLabel = filters.statuts.length === filters.statutsAll.length ?
      "Tous statuts" : filters.statuts.map(function (k) { return STATUT_LABELS[k]; }).join(", ");
    var natureLabel = filters.natures.length === filters.naturesAll.length ?
      "Toutes natures" : filters.natures.map(function (k) { return NATURE_LABELS[k]; }).join(", ");
    var periodeLabel = (filters.start || filters.end) ?
      "Période : " + (filters.start ? DB.fmtDate(filters.start) : "origine") + " → " + (filters.end ? DB.fmtDate(filters.end) : "aujourd'hui") :
      "Période : historique complet";
    var ordreLabel = "Tri : " + (filters.order === "desc" ? "du plus récent au plus ancien" : "du plus ancien au plus récent");
    var materielLabel = (filters.materielTotal === undefined || filters.materielCount === filters.materielTotal) ?
      "Véhicules/matériel : tous" :
      "Véhicules/matériel : " + (filters.materielLabels && filters.materielLabels.length <= 5 ? filters.materielLabels.join(", ") : filters.materielCount + " sélectionné(s)");
    var subtitle = LM.escapeHtml(periodeLabel + "\n" + materielLabel + "\nNature : " + natureLabel + "\nStatuts : " + statutLabel + "\n" + ordreLabel);

    var nbTotal = tickets.length;
    var coutTotal = tickets.reduce(function (a, t) { return a + (Number(t.cout) || 0); }, 0);
    var nbImmobilisants = tickets.filter(function (t) { return t.immobilise; }).length;
    var nbTermines = tickets.filter(function (t) { return t.statut === "termine"; }).length;
    var nbControles = tickets.filter(function (t) { return t.nature === "controle"; }).length;

    var kpisHtml =
      '<div class="pr-kpis">' +
        '<div class="pr-kpi"><div class="pr-kpi-label">Tickets</div><div class="pr-kpi-value">' + nbTotal + '</div></div>' +
        '<div class="pr-kpi"><div class="pr-kpi-label">Dont contrôles</div><div class="pr-kpi-value">' + nbControles + '</div></div>' +
        '<div class="pr-kpi"><div class="pr-kpi-label">Terminés</div><div class="pr-kpi-value">' + nbTermines + '</div></div>' +
        '<div class="pr-kpi"><div class="pr-kpi-label">Dont immobilisants</div><div class="pr-kpi-value">' + nbImmobilisants + '</div></div>' +
        '<div class="pr-kpi"><div class="pr-kpi-label">Coût total</div><div class="pr-kpi-value">' + DB.fmtEUR(coutTotal) + '</div></div>' +
      '</div>';

    // --- Indicateurs complémentaires et statistiques de la sélection exportée ----------------
    var todayIso = DB.todayISO();
    var ouvertsT = tickets.filter(function (t) { return t.statut === "nouveau" || t.statut === "en_cours"; });
    var enRetardT = ouvertsT.filter(function (t) { return t.dateEcheance && t.dateEcheance < todayIso; });
    var repTickets = tickets.filter(function (t) { return (t.nature || "reparation") === "reparation" && t.statut !== "annule"; });
    var coutRep = repTickets.reduce(function (a, t) { return a + (Number(t.cout) || 0); }, 0);
    var finis = repTickets.filter(function (t) { return t.dateDebut && t.dateFin; });
    var dureeMoy = finis.length ? finis.reduce(function (a, t) { return a + Math.max(0, Math.round((new Date(t.dateFin) - new Date(t.dateDebut)) / 86400000)); }, 0) / finis.length : 0;
    kpisHtml +=
      '<div class="pr-kpis">' +
        '<div class="pr-kpi"><div class="pr-kpi-label">Tickets ouverts</div><div class="pr-kpi-value">' + ouvertsT.length + '</div></div>' +
        '<div class="pr-kpi"><div class="pr-kpi-label">Ouverts en retard d\'échéance</div><div class="pr-kpi-value">' + enRetardT.length + '</div></div>' +
        '<div class="pr-kpi"><div class="pr-kpi-label">Coût moyen par réparation</div><div class="pr-kpi-value">' + (repTickets.length ? DB.fmtEUR(coutRep / repTickets.length) : "—") + '</div></div>' +
        '<div class="pr-kpi"><div class="pr-kpi-label">Durée moyenne de résolution</div><div class="pr-kpi-value">' + (finis.length ? dureeMoy.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " j" : "—") + '</div></div>' +
      '</div>';

    var PRc = LM.PR_COL;
    var statsHtml = "";
    if (tickets.length) {
      var stParts = [
        { value: tickets.filter(function (t) { return t.statut === "nouveau"; }).length, color: PRc.early, title: "À réparer" },
        { value: tickets.filter(function (t) { return t.statut === "en_cours"; }).length, color: "#d98b1b", title: "En réparation" },
        { value: nbTermines, color: PRc.ontime, title: "Réparé" },
        { value: tickets.filter(function (t) { return t.statut === "annule"; }).length, color: PRc.muted, title: "Annulé" }
      ];
      // Parties les plus sujettes (réparations + anomalies détectées en contrôle).
      var partCounts = {};
      tickets.forEach(function (t) {
        if ((t.nature || "reparation") === "reparation" && t.statut !== "annule" && t.partieConcernee) {
          partCounts[t.partieConcernee] = partCounts[t.partieConcernee] || { r: 0, a: 0 }; partCounts[t.partieConcernee].r++;
        }
        if (t.nature === "controle") (t.checklist || []).forEach(function (c) {
          if (c.etat !== "probleme") return;
          partCounts[c.key] = partCounts[c.key] || { r: 0, a: 0 }; partCounts[c.key].a++;
        });
      });
      var partList = Object.keys(partCounts).map(function (k) { return { label: DB.listeLabel("partiesControle", k) || "Partie supprimée", r: partCounts[k].r, a: partCounts[k].a }; })
        .sort(function (a, b) { return (b.r + b.a) - (a.r + a.a); }).slice(0, 8);
      var prioCounts = {};
      repTickets.forEach(function (t) { var k = t.priorite || "normale"; prioCounts[k] = (prioCounts[k] || 0) + 1; });
      var prioColors = { basse: PRc.muted, normale: PRc.early, haute: "#d98b1b", urgente: PRc.late };
      // Évolution mensuelle (12 derniers mois) sur la sélection exportée.
      var months = [], now = new Date();
      for (var mi = 11; mi >= 0; mi--) {
        var dm = new Date(now.getFullYear(), now.getMonth() - mi, 1), mm = dm.getMonth() + 1;
        months.push({ key: dm.getFullYear() + "-" + (mm < 10 ? "0" : "") + mm, label: dm.toLocaleDateString("fr-FR", { month: "short", year: "2-digit" }) });
      }
      var evoRep = months.map(function (m) { return repTickets.filter(function (t) { return (t.dateCreation || "").indexOf(m.key) === 0; }).length; });
      var evoAno = months.map(function (m) {
        var n = 0;
        tickets.filter(function (t) { return t.nature === "controle" && (t.dateCreation || "").indexOf(m.key) === 0; }).forEach(function (t) { (t.checklist || []).forEach(function (c) { if (c.etat === "probleme") n++; }); });
        return n;
      });
      // Matériel le plus sujet aux pannes et réparateurs les plus sollicités.
      var grp = {};
      repTickets.forEach(function (t) {
        var gid = t.materielType + "|" + t.materielId;
        var g = grp[gid] = grp[gid] || { t: t, n: 0, cout: 0, last: "" };
        g.n++; g.cout += Number(t.cout) || 0;
        if ((t.dateCreation || "") > g.last) { g.last = t.dateCreation || ""; g.t = t; }
      });
      var topMat = Object.keys(grp).map(function (k) { return grp[k]; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 8);
      var rgrp = {};
      tickets.filter(function (t) { return t.statut !== "annule"; }).forEach(function (t) {
        var nm = (t.reparateur || "").toString().trim(); if (!nm) return;
        var g = rgrp[nm] = rgrp[nm] || { n: 0, cout: 0 }; g.n++; g.cout += Number(t.cout) || 0;
      });
      var topRep = Object.keys(rgrp).sort(function (a, b) { return rgrp[b].n - rgrp[a].n; }).slice(0, 8);

      statsHtml =
        '<div class="pr-section-title">Statistiques de la sélection</div>' +
        '<div class="pr-sub">Répartition des tickets par statut</div>' +
        LM.prStack([{ label: "Tickets", parts: stParts, text: nbTotal + " ticket(s)" }]) +
        '<div class="pr-legend">' + stParts.map(function (x) { return '<span><i style="background:' + x.color + ';"></i>' + x.title + ' (' + x.value + ')</span>'; }).join("") + '</div>' +
        '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Parties les plus sujettes à réparation</div>' +
          (partList.length ? LM.prBars(partList.map(function (x) { return { label: x.label, value: x.r + x.a, text: x.r + " rép." + (x.a ? " · " + x.a + " anom." : ""), color: PRc.late }; })) : '<p class="pr-empty">Aucune partie renseignée.</p>') + '</div>' +
        '<div class="pr-avoid"><div class="pr-sub">Réparations par priorité</div>' +
          LM.prBars(Object.keys(PRIORITES).map(function (k) { return { label: PRIORITES[k].label, value: prioCounts[k] || 0, text: prioCounts[k] || 0, color: prioColors[k] }; })) + '</div></div>' +
        '<div class="pr-sub">Évolution mensuelle (12 derniers mois)</div>' +
        LM.prColumns(months.map(function (m) { return m.label; }), [{ name: "Réparations créées", color: PRc.primary, data: evoRep }, { name: "Anomalies détectées en contrôle", color: PRc.late, data: evoAno }], { height: 130 }) +
        '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Véhicules / matériel les plus sujets aux pannes</div>' +
          (topMat.length ? '<table class="pr-table"><thead><tr><th>Élément</th><th class="num">Réparations</th><th class="num">Coût</th><th>Dernière</th></tr></thead><tbody>' +
            topMat.map(function (g) { return '<tr><td>' + LM.escapeHtml(ticketMaterielCurrentLabel(g.t)) + '</td><td class="num">' + g.n + '</td><td class="num">' + DB.fmtEUR(g.cout) + '</td><td>' + DB.fmtDate(g.last) + '</td></tr>'; }).join("") + '</tbody></table>' : '<p class="pr-empty">Aucune donnée.</p>') + '</div>' +
        '<div class="pr-avoid"><div class="pr-sub">Réparateurs les plus sollicités</div>' +
          (topRep.length ? '<table class="pr-table"><thead><tr><th>Réparateur</th><th class="num">Tickets</th><th class="num">Coût</th></tr></thead><tbody>' +
            topRep.map(function (nm) { return '<tr><td>' + LM.escapeHtml(nm) + '</td><td class="num">' + rgrp[nm].n + '</td><td class="num">' + DB.fmtEUR(rgrp[nm].cout) + '</td></tr>'; }).join("") + '</tbody></table>' : '<p class="pr-empty">Aucun réparateur renseigné.</p>') + '</div></div>';
    }

    var statutBadgeCls = { nouveau: "pr-badge-info", en_cours: "pr-badge-warning", termine: "pr-badge-success", annule: "pr-badge-neutral" };
    var prioBadgeCls = { basse: "pr-badge-neutral", normale: "pr-badge-info", haute: "pr-badge-warning", urgente: "pr-badge-danger" };
    var natureBadgeCls = { reparation: "pr-badge-info", controle: "pr-badge-accent" };

    var tableHtml;
    if (!tickets.length) {
      tableHtml = '<div class="pr-empty">Aucun ticket ne correspond aux filtres sélectionnés.</div>';
    } else {
      tableHtml =
        '<table class="pr-table"><thead><tr>' +
          '<th>Réf.</th><th>Nature</th><th>Matériel</th><th>Titre</th><th>Priorité</th><th>Statut</th><th>Créé le</th><th>Échéance</th><th>Terminé le</th><th>Réparateur</th><th>Coût</th>' +
        '</tr></thead><tbody>' +
        tickets.map(function (t) {
          var prio = PRIORITES[t.priorite] || PRIORITES.normale;
          var nature = t.nature || "reparation";
          return '<tr>' +
            '<td>' + LM.escapeHtml(DB.fmtTicketRef(t.ticketNumber)) + '</td>' +
            '<td><span class="pr-badge ' + natureBadgeCls[nature] + '">' + NATURE_LABELS[nature] + '</span></td>' +
            '<td>' + LM.escapeHtml(ticketMaterielCurrentLabel(t)) + '</td>' +
            '<td>' + LM.escapeHtml(t.titre) + (t.immobilise ? ' <span class="pr-badge pr-badge-danger">Immobilisant</span>' : '') +
              (t.description ? '<div class="pr-desc">' + LM.escapeHtml(t.description) + '</div>' : '') +
              (t.partieConcernee ? '<div class="pr-desc">Partie : ' + LM.escapeHtml(DB.listeLabel("partiesControle", t.partieConcernee) || t.partieConcernee) + '</div>' : '') + '</td>' +
            '<td><span class="pr-badge ' + (prioBadgeCls[t.priorite] || "pr-badge-neutral") + '">' + prio.label + '</span></td>' +
            '<td><span class="pr-badge ' + (statutBadgeCls[t.statut] || "pr-badge-neutral") + '">' + STATUT_LABELS[t.statut] + '</span></td>' +
            '<td>' + DB.fmtDate(t.dateCreation) + '</td>' +
            '<td>' + (t.dateEcheance ? DB.fmtDate(t.dateEcheance) + ((t.statut === "nouveau" || t.statut === "en_cours") && t.dateEcheance < todayIso ? ' <span class="pr-badge pr-badge-danger">Dépassée</span>' : '') : "—") + '</td>' +
            '<td>' + (t.dateFin ? DB.fmtDate(t.dateFin) : "—") + '</td>' +
            '<td>' + (t.reparateur ? LM.escapeHtml(t.reparateur) : "—") + '</td>' +
            '<td>' + (t.cout !== "" && t.cout !== undefined && t.cout !== null ? DB.fmtEUR(t.cout) : "—") + '</td>' +
          '</tr>';
        }).join("") +
        '</tbody></table>';
    }

    // Détail des réparations effectuées : le tableau de synthèse ci-dessus tronque le
    // compte-rendu et la période — on ressort ici, pour chaque ticket de réparation, la partie
    // concernée, la période d'intervention, le coût et le compte-rendu complet du réparateur,
    // pour un rapport consultable sans repasser par l'application.
    var reparationTickets = tickets.filter(function (t) { return (t.nature || "reparation") === "reparation"; });
    var reparationSection = "";
    if (reparationTickets.length) {
      reparationSection =
        '<div class="pr-section-title">Détail des réparations effectuées (' + reparationTickets.length + ')</div>' +
        '<table class="pr-table"><thead><tr>' +
          '<th>Réf.</th><th>Matériel</th><th>Partie concernée</th><th>Période</th><th>Coût</th><th>Compte-rendu</th>' +
        '</tr></thead><tbody>' +
        reparationTickets.map(function (t) {
          var duree = (t.dateDebut && t.dateFin) ? Math.max(0, Math.round((new Date(t.dateFin) - new Date(t.dateDebut)) / 86400000)) : null;
          var periode = (t.dateDebut ? DB.fmtDate(t.dateDebut) : "—") + ' → ' + (t.dateFin ? DB.fmtDate(t.dateFin) : "—") +
            (duree !== null ? '<div class="pr-desc">' + duree + ' jour(s)</div>' : '');
          return '<tr>' +
            '<td>' + LM.escapeHtml(DB.fmtTicketRef(t.ticketNumber)) + '<div class="pr-desc">' + LM.escapeHtml(t.titre) + '</div></td>' +
            '<td>' + LM.escapeHtml(ticketMaterielCurrentLabel(t)) + '</td>' +
            '<td>' + (t.partieConcernee ? LM.escapeHtml(DB.listeLabel("partiesControle", t.partieConcernee) || t.partieConcernee) : "—") + '</td>' +
            '<td>' + periode + '</td>' +
            '<td>' + (t.cout !== "" && t.cout !== undefined && t.cout !== null ? DB.fmtEUR(t.cout) : "—") + '</td>' +
            '<td>' + (t.compteRendu ? LM.escapeHtml(t.compteRendu) : '<span class="pr-desc">—</span>') + '</td>' +
          '</tr>';
        }).join("") +
        '</tbody></table>';
    }

    // Détail des contrôles inclus dans l'export : une mini check-list par contrôle, pour
    // conserver la traçabilité complète des parties inspectées (et pas seulement la ligne de
    // synthèse du tableau ci-dessus).
    var controleTickets = tickets.filter(function (t) { return t.nature === "controle" && (t.checklist || []).length; });
    var controleSection = "";
    if (controleTickets.length) {
      var etatBadgeCls = { ras: "pr-badge-success", surveiller: "pr-badge-warning", probleme: "pr-badge-danger" };
      var etatLabel = { ras: "RAS", surveiller: "À surveiller", probleme: "Problème détecté" };
      controleSection =
        '<div class="pr-section-title">Détail des contrôles effectués (' + controleTickets.length + ')</div>' +
        controleTickets.map(function (t) {
          return '<p style="font-size:12px;font-weight:700;margin:14px 0 4px;">' +
              LM.escapeHtml(DB.fmtTicketRef(t.ticketNumber)) + ' — ' + LM.escapeHtml(ticketMaterielCurrentLabel(t)) +
              ' <span style="font-weight:400;color:#6b7280;">(' + DB.fmtDate(t.dateCreation) + (t.reparateur ? ' · ' + LM.escapeHtml(t.reparateur) : '') + ')</span>' +
            '</p>' +
            '<table class="pr-table"><thead><tr><th>Partie contrôlée</th><th>État</th><th>Remarque</th></tr></thead><tbody>' +
              t.checklist.map(function (c) {
                return '<tr>' +
                  '<td>' + LM.escapeHtml(c.label) + '</td>' +
                  '<td><span class="pr-badge ' + (etatBadgeCls[c.etat] || "pr-badge-neutral") + '">' + (etatLabel[c.etat] || c.etat) + '</span></td>' +
                  '<td>' + (c.remarque ? LM.escapeHtml(c.remarque) : "—") + '</td>' +
                '</tr>';
              }).join("") +
            '</tbody></table>';
        }).join("");
    }

    var body = kpisHtml + statsHtml + '<div class="pr-section-title">Détail des tickets (' + nbTotal + ')</div>' + tableHtml + reparationSection + controleSection;
    LM.printReport("Historique des réparations", body, { subtitle: subtitle });
  }

  function field(label, name, value, type, required, hint) {
    type = type || "text";
    return '<div class="field"><label>' + label + '</label>' +
      '<input type="' + type + '" name="' + name + '" value="' + LM.escapeHtml(value !== undefined && value !== null ? value : "") + '"' + (required ? " required" : "") + ' />' +
      (hint ? '<div class="hint">' + hint + '</div>' : '') +
      '</div>';
  }

  function kpi(iconName, label, value) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }
})();


/* ==== js/analyse.js ==== */
/*! analyse.js - Page d'analyse des livraisons : période, KPIs, graphiques, import Excel, saisie manuelle (pop-up) */
(function () {
  "use strict";

  var period = { preset: "30j", start: null, end: null };
  var journalTab = "import";
  var journalPage = 1;
  var PAGE_SIZE = 20;
  var pendingImport = null; // { rows, headers, mapping }
  var lastImportBatchId = null; // dernier import terminé : permet de l'annuler en un clic depuis l'onglet Import
  var selectedIds = {}; // id livraison -> true ; sélection multiple pour la suppression groupée dans l'onglet Historique (persiste entre les pages, réinitialisée au changement d'onglet)
  // Filtres locaux à l'onglet "Historique & imports" : indépendants de la "Période d'analyse"
  // globale (qui pilote les KPI/graphiques des autres onglets), ils permettent de retrouver
  // rapidement une ou plusieurs entrées précises du journal par date, entrepôt et/ou livreur.
  var histDateMode = "toutes"; // "toutes" (période ci-dessus) | "unique" | "periode"
  var histDateSingle = DB.todayISO();
  var histDateStart = null;
  var histDateEnd = null;
  var histEntIds = null; // null = tous ; sinon tableau d'ids (ou UNASSIGNED)
  var histLivIds = null; // idem

  // Le fichier importé est au niveau "commande" : une ligne = une livraison (un bac/arrêt chez un client).
  // Le nombre de livraisons n'est donc jamais lu depuis une colonne : il vaut toujours 1 par ligne importée,
  // et les KPI/graphiques comptent le nombre de lignes. Seul le nombre de bacs est une valeur par ligne.
  var FIELD_SYNONYMS = {
    date: ["date", "jour"],
    entrepot: ["entrepot", "entrepôt", "site", "warehouse", "depot", "dépôt", "entrepot livraison"],
    livreur: ["livreur", "chauffeur", "driver", "livreur(se)"],
    nbBacs: ["bac", "bacs", "nb bac", "nb bacs", "nombre de bacs", "nb_bacs"],
    tournee: ["tournee", "tournée", "route", "circuit"],
    sequence: ["sequence", "séquence", "ordre", "rang", "passage"],
    client: ["representant du client", "client", "nom client", "contact", "destinataire"],
    numero: ["numero", "numéro", "n°", "num"],
    rue: ["rue", "adresse", "voie"],
    codePostal: ["code postal", "cp", "codepostal"],
    ville: ["ville", "commune", "city"],
    incidents: ["incidents", "incident", "problemes", "problèmes", "anomalies"],
    km: ["km", "kilometres", "kilomètres", "distance", "distance km"],
    commentaire: ["commentaire", "commentaires", "remarque", "remarques", "note", "notes", "observation"]
  };
  var FIELD_LABELS = {
    ignore: "Ignorer cette colonne",
    date: "Date *",
    entrepot: "Entrepôt *",
    livreur: "Livreur",
    nbBacs: "Nb de bacs (par commande)",
    tournee: "Tournée",
    sequence: "Séquence",
    client: "Client",
    numero: "N° de rue",
    rue: "Rue",
    codePostal: "Code postal",
    ville: "Ville",
    incidents: "Incidents",
    km: "Km parcourus",
    commentaire: "Commentaire"
  };

  applyPreset("30j");
  App.registerPage("analyse", { title: "Analyse", subtitle: "Statistiques de livraison sur une période, import de données", render: render });

  // ------------------------------------------------------------------
  // Gestion de la période
  // ------------------------------------------------------------------
  function applyPreset(preset) {
    var end = new Date();
    var start = new Date();
    if (preset === "7j") { start.setDate(end.getDate() - 6); }
    else if (preset === "30j") { start.setDate(end.getDate() - 29); }
    else if (preset === "90j") { start.setDate(end.getDate() - 89); }
    else if (preset === "mois_courant") { start = new Date(end.getFullYear(), end.getMonth(), 1); }
    else if (preset === "mois_dernier") {
      start = new Date(end.getFullYear(), end.getMonth() - 1, 1);
      end = new Date(end.getFullYear(), end.getMonth(), 0);
    }
    period.preset = preset;
    period.start = start.toISOString().slice(0, 10);
    period.end = end.toISOString().slice(0, 10);
  }

  function periodLengthDays() {
    var d1 = new Date(period.start), d2 = new Date(period.end);
    return Math.round((d2 - d1) / 86400000) + 1;
  }

  function previousPeriodRange() {
    var days = periodLengthDays();
    var start = new Date(period.start);
    var prevEnd = new Date(start); prevEnd.setDate(prevEnd.getDate() - 1);
    var prevStart = new Date(prevEnd); prevStart.setDate(prevStart.getDate() - days + 1);
    return { start: prevStart.toISOString().slice(0, 10), end: prevEnd.toISOString().slice(0, 10) };
  }

  function livraisonsInRange(start, end) {
    return DB.list("livraisons").filter(function (r) { return r.date >= start && r.date <= end; });
  }

  // ------------------------------------------------------------------
  // Contrôle des imports (cadre au-dessus du Journal des livraisons)
  //
  // Rapproche le journal des livraisons du Planning : chaque livreur marqué « Travail » un jour
  // donné (et déjà embauché à cette date) doit avoir au moins une entrée dans le journal ce
  // jour-là. Quatre types d'alertes, du plus global au plus précis :
  //   - date       : aucune livraison importée ce jour-là, alors que des livreurs étaient prévus ;
  //   - entrepot   : des livraisons existent ce jour-là, mais aucune pour cet entrepôt ;
  //   - livreur    : l'entrepôt a des livraisons, mais pas pour ce livreur prévu au planning ;
  //   - incoherence: des livraisons sont saisies pour un livreur en repos/absence au planning,
  //                  ou avant sa date d'embauche.
  // Le contrôle suit la « Période d'analyse » choisie en haut de page et s'arrête à hier
  // (la journée en cours n'est pas terminée, donc pas encore attendue).
  // ------------------------------------------------------------------
  var ctrlFilter = "all"; // all | date | entrepot | livreur | incoherence
  var ctrlShowAll = false;
  var ctrlShowIgnored = false;
  var CTRL_VISIBLE = 6;
  var CTRL_KINDS = {
    date: { label: "Dates", icon: "calendar", color: "#d64545", tint: "rgba(214, 69, 69, 0.13)" },
    entrepot: { label: "Entrepôts", icon: "entrepot", color: "#e07400", tint: "rgba(255, 138, 0, 0.14)" },
    livreur: { label: "Livreurs", icon: "livreur", color: "#3454d1", tint: "rgba(52, 84, 209, 0.12)" },
    incoherence: { label: "Incohérences", icon: "alert", color: "#7c4dd6", tint: "rgba(124, 77, 214, 0.13)" }
  };
  var CTRL_ORDER = { date: 0, entrepot: 1, livreur: 2, incoherence: 3 };

  function ctrlAddDays(iso, n) {
    var p = iso.split("-");
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n);
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }

  function ctrlDateLabel(iso) {
    return new Date(iso + "T00:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
  }

  function ctrlPrimaryEntrepot(l) {
    return (l && Array.isArray(l.entrepotIds) && l.entrepotIds[0]) || null;
  }

  function ctrlTypeLabel(type) {
    if (type === "repos") return "Repos";
    if (type === "travail") return "Travail";
    return DB.listeLabel("typesAbsence", type) || "Absence";
  }

  function computeControle(start, end) {
    var yesterday = ctrlAddDays(DB.todayISO(), -1);
    var last = end < yesterday ? end : yesterday;
    var res = { notifs: [], last: last, jours: 0, prevues: 0, couvertes: 0, planningVide: true };
    if (!start || start > last) return res;

    var livreurs = DB.list("livreurs");
    var byDate = {};
    DB.list("livraisons").forEach(function (r) {
      if (r.date < start || r.date > last) return;
      var o = byDate[r.date];
      if (!o) { o = byDate[r.date] = { total: 0, liv: {}, ent: {} }; }
      o.total++;
      if (r.livreurId) o.liv[r.livreurId] = (o.liv[r.livreurId] || 0) + 1;
      if (r.entrepotId) o.ent[r.entrepotId] = (o.ent[r.entrepotId] || 0) + 1;
    });
    var plan = {};
    DB.list("planningEntrees").forEach(function (e) {
      if (e.date >= start && e.date <= last) { plan[e.livreurId + "|" + e.date] = e; res.planningVide = false; }
    });
    var actifs = livreurs.filter(function (l) { return l.statut !== "inactif"; });

    var d = start;
    while (d <= last) {
      res.jours++;
      var info = byDate[d] || { total: 0, liv: {}, ent: {} };
      var dd = d;
      var present = actifs.filter(function (l) {
        var e = plan[l.id + "|" + dd];
        return DB.livreurEmbaucheLe(l, dd) && e && e.type === "travail";
      });
      res.prevues += present.length;
      var uncovered = present.filter(function (l) { return !info.liv[l.id]; });
      res.couvertes += present.length - uncovered.length;

      if (uncovered.length) {
        if (info.total === 0) {
          // Rien d'importé ce jour-là : une seule alerte « date » plutôt qu'une par livreur.
          var ents = [];
          present.forEach(function (l) { var pe = ctrlPrimaryEntrepot(l); if (pe && ents.indexOf(pe) === -1) ents.push(pe); });
          res.notifs.push({ key: "date|" + d, kind: "date", date: d, entrepotIds: ents, livreurIds: present.map(function (l) { return l.id; }) });
        } else {
          var groups = {};
          uncovered.forEach(function (l) {
            var pe = ctrlPrimaryEntrepot(l) || "";
            (groups[pe] = groups[pe] || []).push(l);
          });
          Object.keys(groups).forEach(function (pe) {
            var arr = groups[pe];
            if (pe && !info.ent[pe]) {
              res.notifs.push({ key: "entrepot|" + dd + "|" + pe, kind: "entrepot", date: dd, entrepotIds: [pe], livreurIds: arr.map(function (l) { return l.id; }) });
            } else {
              arr.forEach(function (l) {
                res.notifs.push({ key: "livreur|" + dd + "|" + l.id, kind: "livreur", date: dd, entrepotIds: pe ? [pe] : [], livreurIds: [l.id] });
              });
            }
          });
        }
      }

      // Incohérences : livraisons saisies pour un livreur absent/en repos, ou pas encore embauché.
      Object.keys(info.liv).forEach(function (livId) {
        var l = DB.get("livreurs", livId);
        if (!l) return;
        var e = plan[livId + "|" + dd];
        var reason = null, label = "";
        if (!DB.livreurEmbaucheLe(l, dd)) { reason = "embauche"; label = "avant l'embauche"; }
        else if (e && e.type !== "travail") { reason = "absence"; label = ctrlTypeLabel(e.type); }
        if (!reason) return;
        var pe = ctrlPrimaryEntrepot(l);
        res.notifs.push({ key: "incoherence|" + dd + "|" + livId, kind: "incoherence", date: dd, entrepotIds: pe ? [pe] : [], livreurIds: [livId], reason: reason, reasonLabel: label, count: info.liv[livId] });
      });

      d = ctrlAddDays(d, 1);
    }

    res.notifs.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1; // plus récent d'abord
      return CTRL_ORDER[a.kind] - CTRL_ORDER[b.kind];
    });
    return res;
  }

  function ctrlEntrepotNames(ids) {
    return ids.map(function (id) { return DB.entrepotNom(id) || "Entrepôt supprimé"; });
  }

  function ctrlLivreurName(id) {
    return DB.livreurNom(id) || "Livreur supprimé";
  }

  function ctrlNotifText(n) {
    var nbLiv = n.livreurIds.length;
    if (n.kind === "date") {
      return {
        title: "Aucune livraison importée ce jour-là",
        sub: nbLiv + " livreur" + (nbLiv > 1 ? "s" : "") + " prévu" + (nbLiv > 1 ? "s" : "") + " au planning, aucune entrée dans le journal."
      };
    }
    if (n.kind === "entrepot") {
      return {
        title: "Aucune livraison pour cet entrepôt",
        sub: nbLiv + " livreur" + (nbLiv > 1 ? "s" : "") + " prévu" + (nbLiv > 1 ? "s" : "") + " : " + n.livreurIds.map(ctrlLivreurName).join(", ") + "."
      };
    }
    if (n.kind === "livreur") {
      var e = DB.planningEntreeFor(n.livreurIds[0], n.date);
      var h = e && e.heureDebut ? " (" + e.heureDebut + "–" + e.heureFin + ")" : "";
      return { title: "Aucune livraison pour ce livreur", sub: "Prévu au planning" + h + ", mais aucune entrée dans le journal ce jour-là." };
    }
    if (n.reason === "embauche") {
      var l = DB.get("livreurs", n.livreurIds[0]);
      return { title: "Livraisons avant l'embauche", sub: n.count + " entrée" + (n.count > 1 ? "s" : "") + " pour un livreur embauché le " + DB.fmtDate(l && l.dateEmbauche) + "." };
    }
    return { title: "Livraisons un jour d'absence", sub: n.count + " entrée" + (n.count > 1 ? "s" : "") + " alors que le planning indique « " + n.reasonLabel + " »." };
  }

  function ctrlChipsHtml(n) {
    var html = '<span class="ctrl-chip">' + LM.icon("calendar") + LM.escapeHtml(ctrlDateLabel(n.date)) + '</span>';
    ctrlEntrepotNames(n.entrepotIds).forEach(function (nm) { html += '<span class="ctrl-chip">' + LM.icon("entrepot") + LM.escapeHtml(nm) + '</span>'; });
    if (n.kind === "livreur" || n.kind === "incoherence") {
      html += '<span class="ctrl-chip">' + LM.icon("livreur") + LM.escapeHtml(ctrlLivreurName(n.livreurIds[0])) + '</span>';
    }
    return html;
  }

  function renderControlCard() {
    var card = document.getElementById("controlCard");
    if (!card) return;
    var res = computeControle(period.start, period.end);
    var ign = DB.getControleIgnores();
    var active = res.notifs.filter(function (n) { return !ign[n.key]; });
    var ignoredN = res.notifs.length - active.length;
    var counts = { date: 0, entrepot: 0, livreur: 0, incoherence: 0 };
    active.forEach(function (n) { counts[n.kind]++; });
    var base = ctrlShowIgnored ? res.notifs : active;
    var shown = ctrlFilter === "all" ? base : base.filter(function (n) { return n.kind === ctrlFilter; });
    var visible = ctrlShowAll ? shown : shown.slice(0, CTRL_VISIBLE);
    var pct = res.prevues ? Math.round((res.couvertes / res.prevues) * 100) : 100;
    var rangeTxt = res.last >= period.start ? "du " + DB.fmtDate(period.start) + " au " + DB.fmtDate(res.last) : "";

    var statusBadge = !res.prevues && res.planningVide ? '<span class="badge badge-muted">Planning vide</span>' :
      (active.length ? '<span class="badge badge-warning">' + active.length + ' à vérifier</span>' : '<span class="badge badge-success">À jour</span>');

    var filtersHtml = '<button type="button" class="ctrl-filter' + (ctrlFilter === "all" ? " active" : "") + '" data-ctrlf="all">Tout <span class="ctrl-filter-n">' + active.length + '</span></button>' +
      Object.keys(CTRL_KINDS).map(function (k) {
        return '<button type="button" class="ctrl-filter' + (ctrlFilter === k ? " active" : "") + '" data-ctrlf="' + k + '"><span class="ctrl-dot" style="background:' + CTRL_KINDS[k].color + ';"></span>' + CTRL_KINDS[k].label + ' <span class="ctrl-filter-n">' + counts[k] + '</span></button>';
      }).join("");

    var listHtml;
    if (!res.prevues && res.planningVide && !res.notifs.length) {
      listHtml = '<div class="ctrl-empty">' + LM.icon("calendar") + '<div><strong>Aucun jour « Travail » dans le planning sur cette période.</strong><br><span class="text-sm">Le contrôle compare le journal aux jours travaillés du Planning : renseignez-le (ou utilisez « Proposer planning ») pour activer les alertes.</span></div><a class="btn btn-secondary btn-sm" href="#/planning">Ouvrir le planning</a></div>';
    } else if (!shown.length) {
      listHtml = '<div class="ctrl-empty ctrl-empty-ok">' + LM.icon("check") + '<div><strong>' + (active.length ? "Aucune alerte dans cette catégorie." : "Tout est à jour.") + '</strong><br><span class="text-sm">' + (active.length ? "Choisissez une autre catégorie ci-dessus pour voir les alertes restantes." : "Chaque livreur prévu au planning a des livraisons importées sur la période contrôlée.") + '</span></div></div>';
    } else {
      listHtml = '<div class="ctrl-list">' + visible.map(function (n) {
        var k = CTRL_KINDS[n.kind], t = ctrlNotifText(n), isIgn = !!ign[n.key];
        return '<div class="ctrl-notif' + (isIgn ? " ctrl-ignored" : "") + '" data-ctrlkey="' + LM.escapeHtml(n.key) + '" role="button" tabindex="0" style="--ctrl-color:' + k.color + ';--ctrl-tint:' + k.tint + ';" title="Cliquer pour voir le détail et les actions">' +
          '<span class="ctrl-notif-icon">' + LM.icon(k.icon) + '</span>' +
          '<div class="ctrl-notif-body">' +
            '<div class="ctrl-notif-title">' + LM.escapeHtml(t.title) + (isIgn ? ' <span class="badge badge-muted">Ignorée</span>' : '') + '</div>' +
            '<div class="ctrl-notif-chips">' + ctrlChipsHtml(n) + '</div>' +
            '<div class="ctrl-notif-sub">' + LM.escapeHtml(t.sub) + '</div>' +
          '</div>' +
          '<div class="ctrl-notif-actions">' +
            (isIgn ? '<button type="button" class="btn btn-secondary btn-sm" data-ctrlrestore="' + LM.escapeHtml(n.key) + '">Restaurer</button>' :
              '<button type="button" class="btn btn-primary btn-sm" data-ctrlquick="' + LM.escapeHtml(n.key) + '">' + (n.kind === "incoherence" ? LM.icon("eye") + ' Voir' : LM.icon("edit") + ' Saisir') + '</button>' +
              '<button type="button" class="btn btn-ghost btn-sm btn-icon" data-ctrlignore="' + LM.escapeHtml(n.key) + '" title="Ignorer cette alerte">' + LM.icon("close") + '</button>') +
          '</div>' +
        '</div>';
      }).join("") + '</div>' +
      (shown.length > CTRL_VISIBLE ? '<div class="ctrl-more"><button type="button" class="btn btn-secondary btn-sm" id="ctrlMoreBtn">' + (ctrlShowAll ? "Réduire la liste" : "Afficher les " + (shown.length - CTRL_VISIBLE) + " autres alertes") + '</button></div>' : '');
    }

    card.innerHTML =
      '<div class="card-header"><div><h2>Contrôle des imports</h2><p>Compare le journal des livraisons au Planning (jours « Travail ») ' + (rangeTxt ? rangeTxt + ', hier au plus tard' : 'sur la période choisie') + ' — pour repérer les dates, entrepôts ou livreurs oubliés.</p></div>' + statusBadge + '</div>' +
      '<div class="ctrl-summary">' +
        '<div class="ctrl-cover"><div class="ctrl-cover-top"><span>Couverture des imports</span><strong>' + pct + ' %</strong></div><div class="ctrl-bar"><div class="ctrl-bar-fill' + (pct < 100 ? " ctrl-bar-warn" : "") + '" style="width:' + pct + '%;"></div></div><div class="text-sm text-faint">' + DB.fmtNum(res.couvertes) + ' / ' + DB.fmtNum(res.prevues) + ' journées de livreur prévues ont des livraisons importées</div></div>' +
        '<div class="ctrl-filters">' + filtersHtml + '</div>' +
      '</div>' +
      (ignoredN || ctrlShowIgnored ? '<div class="ctrl-toolbar"><button type="button" class="text-link" id="ctrlToggleIgnored">' + (ctrlShowIgnored ? "Masquer les alertes ignorées" : "Afficher les alertes ignorées (" + ignoredN + ")") + '</button></div>' : '') +
      listHtml;

    card.querySelectorAll("[data-ctrlf]").forEach(function (b) {
      b.addEventListener("click", function () { ctrlFilter = b.getAttribute("data-ctrlf"); ctrlShowAll = false; renderControlCard(); });
    });
    var tg = card.querySelector("#ctrlToggleIgnored");
    if (tg) tg.addEventListener("click", function () { ctrlShowIgnored = !ctrlShowIgnored; renderControlCard(); });
    var more = card.querySelector("#ctrlMoreBtn");
    if (more) more.addEventListener("click", function () { ctrlShowAll = !ctrlShowAll; renderControlCard(); });

    function byKey(key) { return res.notifs.filter(function (n) { return n.key === key; })[0]; }
    card.querySelectorAll(".ctrl-notif").forEach(function (el) {
      function open() { var n = byKey(el.getAttribute("data-ctrlkey")); if (n) openControleModal(n); }
      el.addEventListener("click", open);
      el.addEventListener("keydown", function (e) { if (e.target === el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); open(); } });
    });
    card.querySelectorAll("[data-ctrlquick]").forEach(function (b) {
      b.addEventListener("click", function (e) {
        e.stopPropagation();
        var n = byKey(b.getAttribute("data-ctrlquick"));
        if (!n) return;
        if (n.kind === "incoherence") ctrlShowEntries(n); else ctrlPrefillManual(n, n.livreurIds);
      });
    });
    card.querySelectorAll("[data-ctrlignore]").forEach(function (b) {
      b.addEventListener("click", function (e) {
        e.stopPropagation();
        DB.setControleIgnore(b.getAttribute("data-ctrlignore"), true);
        LM.toast("Alerte ignorée. Vous pouvez la retrouver via « Afficher les alertes ignorées ».", "success");
        renderControlCard();
      });
    });
    card.querySelectorAll("[data-ctrlrestore]").forEach(function (b) {
      b.addEventListener("click", function (e) {
        e.stopPropagation();
        DB.setControleIgnore(b.getAttribute("data-ctrlrestore"), false);
        renderControlCard();
      });
    });
  }

  function ctrlScrollToJournal() {
    var el = document.getElementById("journalCard");
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // Ouvre le pop-up « Saisie manuelle » avec la date et les livreurs (et leur entrepôt) déjà
  // préparés ; l'utilisateur n'a plus qu'à renseigner les chiffres.
  function ctrlPrefillManual(n, livreurIds) {
    var pairs = [], sansEntrepot = 0;
    livreurIds.forEach(function (livId) {
      var l = DB.get("livreurs", livId);
      var entId = ctrlPrimaryEntrepot(l) || (n.entrepotIds.length === 1 ? n.entrepotIds[0] : null);
      if (!entId) sansEntrepot++;
      pairs.push({ entrepotId: entId, livreurId: livId });
    });
    saisiePrefill(n.date, pairs);
    LM.closeModal();
    openSaisieModal();
    if (sansEntrepot) LM.toast(sansEntrepot + " livreur(s) sans entrepôt rattaché : ajoutez l'entrepôt à la main.", "danger");
  }

  // Affiche dans « Historique & imports » les entrées du jour pour le livreur concerné.
  function ctrlShowEntries(n) {
    histDateMode = "unique";
    histDateSingle = n.date;
    histEntIds = null;
    histLivIds = [n.livreurIds[0]];
    journalTab = "historique";
    journalPage = 1;
    selectedIds = {};
    LM.closeModal();
    render(document.getElementById("content"));
    ctrlScrollToJournal();
  }

  function ctrlOpenPlanning(date) {
    LM.closeModal();
    App.pendingPlanningFocus = date;
    location.hash = "#/planning";
  }

  function openControleModal(n) {
    var ign = !!DB.getControleIgnores()[n.key];
    var t = ctrlNotifText(n), k = CTRL_KINDS[n.kind];
    var isInc = n.kind === "incoherence";
    var rowsHtml = n.livreurIds.map(function (livId) {
      var l = DB.get("livreurs", livId);
      var e = DB.planningEntreeFor(livId, n.date);
      var entNames = l ? ctrlEntrepotNames((l.entrepotIds || []).slice(0, 1)) : [];
      var planTxt = isInc ? (n.reason === "embauche" ? "Embauche le " + DB.fmtDate(l && l.dateEmbauche) : ctrlTypeLabel(e && e.type)) :
        (e && e.heureDebut ? e.heureDebut + " – " + e.heureFin : "Travail");
      return '<tr>' +
        '<td><strong>' + LM.escapeHtml(ctrlLivreurName(livId)) + '</strong></td>' +
        '<td class="text-sm">' + LM.escapeHtml(entNames[0] || "—") + '</td>' +
        '<td class="text-sm">' + LM.escapeHtml(planTxt) + '</td>' +
        '<td class="actions">' +
          (isInc ? '' :
            '<button type="button" class="btn btn-secondary btn-sm" data-ctrlsaisir="' + livId + '">' + LM.icon("edit") + ' Saisir</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-ctrlrepos="' + livId + '" title="Ce livreur n\'a pas travaillé ce jour-là : passer sa case du planning en « Repos »">Pas travaillé</button>') +
        '</td>' +
      '</tr>';
    }).join("");

    LM.openModal({
      title: LM.escapeHtml(t.title),
      wide: true,
      bodyHtml:
        '<div class="ctrl-modal-head" style="--ctrl-color:' + k.color + ';--ctrl-tint:' + k.tint + ';"><span class="ctrl-notif-icon">' + LM.icon(k.icon) + '</span><div><div class="ctrl-notif-chips">' + ctrlChipsHtml(n) + '</div><p class="text-sm" style="margin:8px 0 0;">' + LM.escapeHtml(t.sub) + '</p></div></div>' +
        '<div class="table-wrap" style="margin-top:14px;"><table><thead><tr><th>Livreur</th><th>Entrepôt</th><th>' + (isInc ? "Au planning" : "Prévu") + '</th><th></th></tr></thead><tbody>' + rowsHtml + '</tbody></table></div>' +
        (isInc ? '' : '<p class="hint" style="margin-top:12px;"><strong>Saisir</strong> prépare la ligne dans la saisie manuelle. <strong>Pas travaillé</strong> corrige le planning (case passée en « Repos ») si le livreur n\'était finalement pas là : l\'alerte disparaît.</p>'),
      footerHtml:
        '<button class="btn btn-secondary" id="ctrlCloseBtn">Fermer</button>' +
        '<button class="btn btn-ghost" id="ctrlPlanBtn">' + LM.icon("calendar") + ' Voir le planning</button>' +
        (ign ? '<button class="btn btn-ghost" id="ctrlRestoreBtn">Restaurer l\'alerte</button>' : '<button class="btn btn-ghost" id="ctrlIgnoreBtn">Ignorer</button>') +
        (isInc ? '<button class="btn btn-secondary" id="ctrlEntriesBtn">' + LM.icon("eye") + ' Voir les entrées</button>' +
                 (n.reason === "absence" ? '<button class="btn btn-primary" id="ctrlTravailBtn">Passer en « Travail » au planning</button>' : '') :
                 (n.livreurIds.length > 1 ? '<button class="btn btn-primary" id="ctrlAllBtn">' + LM.icon("edit") + ' Saisir pour les ' + n.livreurIds.length + ' livreurs</button>' : '')),
      onMount: function (modal) {
        function on(id, fn) { var el = modal.querySelector(id); if (el) el.addEventListener("click", fn); }
        on("#ctrlCloseBtn", LM.closeModal);
        on("#ctrlPlanBtn", function () { ctrlOpenPlanning(n.date); });
        on("#ctrlIgnoreBtn", function () { DB.setControleIgnore(n.key, true); LM.closeModal(); LM.toast("Alerte ignorée.", "success"); renderControlCard(); });
        on("#ctrlRestoreBtn", function () { DB.setControleIgnore(n.key, false); LM.closeModal(); renderControlCard(); });
        on("#ctrlEntriesBtn", function () { ctrlShowEntries(n); });
        on("#ctrlAllBtn", function () { ctrlPrefillManual(n, n.livreurIds); });
        on("#ctrlTravailBtn", function () {
          var reg = DB.getPlanningReglages();
          DB.upsertPlanningEntree(n.livreurIds[0], n.date, { type: "travail", heureDebut: reg.heureDebut, heureFin: reg.heureFin, pauseDuree: reg.pauseActive ? reg.pauseDuree : 0, commentaire: "", fromDemande: false });
          LM.closeModal();
          LM.toast("Planning corrigé : " + ctrlLivreurName(n.livreurIds[0]) + " est maintenant en « Travail » le " + DB.fmtDate(n.date) + ".", "success");
          renderControlCard();
        });
        modal.querySelectorAll("[data-ctrlsaisir]").forEach(function (b) {
          b.addEventListener("click", function () { ctrlPrefillManual(n, [b.getAttribute("data-ctrlsaisir")]); });
        });
        modal.querySelectorAll("[data-ctrlrepos]").forEach(function (b) {
          b.addEventListener("click", function () {
            var livId = b.getAttribute("data-ctrlrepos");
            DB.upsertPlanningEntree(livId, n.date, { type: "repos", heureDebut: "", heureFin: "", pauseDuree: 0, commentaire: "", fromDemande: false });
            LM.closeModal();
            LM.toast(ctrlLivreurName(livId) + " passé(e) en « Repos » le " + DB.fmtDate(n.date) + " au planning.", "success");
            renderControlCard();
          });
        });
      }
    });
  }

  // ------------------------------------------------------------------
  // Rendu principal
  // ------------------------------------------------------------------
  function render(content) {
    content.innerHTML =
      '<div class="card">' +
        '<div class="card-header"><div><h2>Période d\'analyse</h2><p>Choisissez une période pour filtrer les statistiques ci-dessous.</p></div>' +
          '<div class="flex gap-8"><button class="btn btn-primary" id="btnSaisie">' + LM.icon("plus") + ' Saisie manuelle</button><button class="btn btn-secondary" id="btnExportAnalyseXlsx">' + LM.icon("download") + ' Exporter en Excel</button>' +
          '<button class="btn btn-pdf" id="btnExportAnalysePdf">' + LM.icon("file") + ' Exporter en PDF</button></div>' +
        '</div>' +
        '<div class="flex gap-8" style="flex-wrap:wrap;margin-bottom:14px;" id="presetRow"></div>' +
        '<div class="form-row" id="customRow" style="' + (period.preset === "custom" ? "" : "display:none;") + '">' +
          '<div class="field"><label>Du</label><input type="date" id="customStart" value="' + period.start + '" /></div>' +
          '<div class="field"><label>Au</label><input type="date" id="customEnd" value="' + period.end + '" /></div>' +
          '<div class="field" style="align-self:flex-end;"><button class="btn btn-secondary" id="applyCustom">Appliquer</button></div>' +
        '</div>' +
      '</div>' +
      '<div class="grid grid-4" id="kpiRow" style="margin-bottom:22px;"></div>' +
      '<div class="grid grid-4" id="kpiRow2" style="margin-bottom:22px;display:none;"></div>' +
      '<div id="punctRow"></div>' +
      '<div class="grid grid-2">' +
        '<div class="card"><h3>Livraisons par jour</h3><p class="text-sm">Évolution sur la période sélectionnée.</p><div id="chartLine" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Livraisons &amp; bacs par entrepôt</h3><p class="text-sm">Comparaison entre sites.</p><div id="chartBarEnt" style="margin-top:10px;"></div></div>' +
      '</div>' +
      '<div class="grid grid-2">' +
        '<div class="card"><h3>Répartition des livraisons par entrepôt</h3><p class="text-sm">Part de chaque site sur la période.</p><div id="chartDonut" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Top livreurs</h3><p class="text-sm">Classement par nombre de livraisons.</p><div id="chartBarLiv" style="margin-top:10px;"></div></div>' +
      '</div>' +
      '<div id="punctCharts"></div>' +
      '<div id="bacsSection"></div>' +
      '<div id="distSection"></div>' +
      '<div class="card" id="rankingsCard"></div>' +
      '<div class="card" id="worstDaysCard"></div>' +
      '<div class="card" id="controlCard"></div>' +
      '<div class="card" id="journalCard">' +
        '<div class="card-header"><div><h2>Journal des livraisons</h2><p>Importez un fichier Excel, saisissez des entrées manuelles ou consultez l\'historique.</p></div>' +
          '<button class="btn btn-primary" id="btnSaisieJournal">' + LM.icon("plus") + ' Saisie manuelle</button></div>' +
        '<div class="tabs">' +
          '<button class="tab-btn' + (journalTab === "import" ? " active" : "") + '" data-tab="import">Import Excel</button>' +
          '<button class="tab-btn' + (journalTab === "historique" ? " active" : "") + '" data-tab="historique">Historique &amp; imports</button>' +
        '</div>' +
        '<div id="journalPanel"></div>' +
      '</div>';

    renderPresetRow();
    renderKpis();
    renderCharts();
    renderControlCard();
    renderJournalTab();

    document.getElementById("btnExportAnalysePdf").addEventListener("click", openExportAnalysePdfModal);
    document.getElementById("btnSaisie").addEventListener("click", openSaisieModal);
    document.getElementById("btnSaisieJournal").addEventListener("click", openSaisieModal);
    document.getElementById("btnExportAnalyseXlsx").addEventListener("click", exportAnalyseXlsx);

    content.querySelectorAll("[data-tab]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        journalTab = btn.getAttribute("data-tab");
        journalPage = 1;
        selectedIds = {};
        render(content);
      });
    });
  }

  function renderPresetRow() {
    var presets = [
      { key: "7j", label: "7 derniers jours" },
      { key: "30j", label: "30 derniers jours" },
      { key: "90j", label: "90 derniers jours" },
      { key: "mois_courant", label: "Mois en cours" },
      { key: "mois_dernier", label: "Mois dernier" },
      { key: "custom", label: "Période personnalisée" }
    ];
    var row = document.getElementById("presetRow");
    row.innerHTML = presets.map(function (p) {
      return '<button class="btn btn-sm ' + (period.preset === p.key ? "btn-primary" : "btn-secondary") + '" data-preset="' + p.key + '">' + p.label + '</button>';
    }).join("");
    row.querySelectorAll("[data-preset]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var key = btn.getAttribute("data-preset");
        if (key === "custom") {
          period.preset = "custom";
          document.getElementById("customRow").style.display = "";
          renderPresetRow();
          return;
        }
        applyPreset(key);
        renderPresetRow();
        renderKpis();
        renderCharts();
        renderControlCard();
        if (journalTab === "historique") { journalPage = 1; renderJournalTab(); }
      });
    });
    var applyCustomBtn = document.getElementById("applyCustom");
    if (applyCustomBtn) {
      applyCustomBtn.addEventListener("click", function () {
        var s = document.getElementById("customStart").value;
        var e = document.getElementById("customEnd").value;
        if (!s || !e || s > e) { LM.toast("Plage de dates invalide.", "danger"); return; }
        period.preset = "custom"; period.start = s; period.end = e;
        renderKpis();
        renderCharts();
        renderControlCard();
        if (journalTab === "historique") { journalPage = 1; renderJournalTab(); }
      });
    }
  }

  // ------------------------------------------------------------------
  // KPIs
  // ------------------------------------------------------------------
  function sumField(rows, field) { return rows.reduce(function (a, r) { return a + (Number(r[field]) || 0); }, 0); }

  function trendHtml(current, previous) {
    if (!previous) return '<div class="kpi-trend flat">Pas de période de référence</div>';
    var diff = current - previous;
    var pct = previous !== 0 ? Math.round((diff / previous) * 100) : (current > 0 ? 100 : 0);
    var cls = diff > 0 ? "up" : diff < 0 ? "down" : "flat";
    var arrow = diff > 0 ? "▲" : diff < 0 ? "▼" : "→";
    return '<div class="kpi-trend ' + cls + '">' + arrow + ' ' + (pct >= 0 ? "+" : "") + pct + '% vs période précédente</div>';
  }

  function renderKpis() {
    var rows = livraisonsInRange(period.start, period.end);
    var prev = previousPeriodRange();
    var prevRows = livraisonsInRange(prev.start, prev.end);

    var nbLivraisons = sumField(rows, "nbLivraisons");
    var nbBacs = sumField(rows, "nbBacs");
    var km = sumField(rows, "km");
    var incidents = sumField(rows, "incidents");

    var prevLivraisons = sumField(prevRows, "nbLivraisons");
    var prevBacs = sumField(prevRows, "nbBacs");
    var prevKm = sumField(prevRows, "km");
    var prevIncidents = sumField(prevRows, "incidents");

    document.getElementById("kpiRow").innerHTML =
      kpi("truck", "Livraisons", DB.fmtNum(nbLivraisons), trendHtml(nbLivraisons, prevLivraisons)) +
      kpi("box", "Bacs livrés", DB.fmtNum(nbBacs), trendHtml(nbBacs, prevBacs)) +
      kpi("zones", "Kilomètres parcourus", DB.fmtNum(Math.round(km)), trendHtml(km, prevKm)) +
      kpi("alert", "Incidents signalés", DB.fmtNum(incidents), trendHtml(incidents, prevIncidents));
    renderPunctKpis(rows, prevRows);
    renderPunctuality(rows);
  }

  // ------------------------------------------------------------------
  // Ponctualité : cadres de statistiques et graphiques (en avance / à l'heure / en retard)
  // ------------------------------------------------------------------
  function cssColor(name, fb) {
    try { var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); return v || fb; } catch (e) { return fb; }
  }
  function punctColors() {
    return { early: cssColor("--color-info", "#2f7dd1"), ontime: cssColor("--color-success", "#1f9d61"), late: cssColor("--color-danger", "#d64545") };
  }
  function fmtPct(n) { return (Math.round(n * 10) / 10).toLocaleString("fr-FR") + " %"; }

  // Commandes dont la ponctualité est renseignée (saisie manuelle ou fiche d'entrée) : en avance,
  // à l'heure et en retard (retards signalés). Les entrées sans classement sont ignorées.
  function punctStats(rows) {
    var pr = rows.filter(function (r) { return r.nbEnAvance != null || r.nbALHeure != null; });
    var avance = sumField(pr, "nbEnAvance"), alh = sumField(pr, "nbALHeure"), ret = sumRetard(pr);
    return { rows: pr, avance: avance, alh: alh, ret: ret, total: avance + alh + ret };
  }

  // Évolution d'une part (en %) par rapport à la période précédente, en points. inverse : une hausse est négative.
  function ptTrendHtml(cur, prev, inverse) {
    if (prev == null) return '<div class="kpi-trend flat">Pas de période de référence</div>';
    var diff = Math.round((cur - prev) * 10) / 10;
    var up = inverse ? diff < 0 : diff > 0, down = inverse ? diff > 0 : diff < 0;
    var cls = diff === 0 ? "flat" : (up ? "up" : "down");
    var arrow = diff > 0 ? "▲" : diff < 0 ? "▼" : "→";
    return '<div class="kpi-trend ' + cls + '">' + arrow + ' ' + (diff > 0 ? "+" : "") + diff.toLocaleString("fr-FR") + ' pt vs période précédente</div>';
  }

  function renderPunctKpis(rows, prevRows) {
    var host = document.getElementById("kpiRow2");
    if (!host) return;
    var s = punctStats(rows);
    if (!s.total) { host.innerHTML = ""; host.style.display = "none"; return; }
    host.style.display = "";
    var p = punctStats(prevRows);
    var share = function (n, t) { return t ? n / t * 100 : null; };
    var val = function (n) { return DB.fmtNum(n) + ' <span class="kpi-sub">(' + fmtPct(n / s.total * 100) + ')</span>'; };
    var ponct = (s.avance + s.alh) / s.total * 100;
    host.innerHTML =
      kpi("trend", "Livrées en avance", val(s.avance), ptTrendHtml(s.avance / s.total * 100, share(p.avance, p.total), false)) +
      kpi("clock", "Livrées à l'heure", val(s.alh), ptTrendHtml(s.alh / s.total * 100, share(p.alh, p.total), false)) +
      kpi("retard", "Livrées en retard", val(s.ret), ptTrendHtml(s.ret / s.total * 100, share(p.ret, p.total), true)) +
      kpi("check", "Taux de ponctualité", fmtPct(ponct), ptTrendHtml(ponct, p.total ? (p.avance + p.alh) / p.total * 100 : null, false));
  }

  // Bandeau « Ponctualité » : répartition en avance / à l'heure / en retard (masqué sans donnée).
  function renderPunctuality(rows) {
    var host = document.getElementById("punctRow");
    if (!host) return;
    var s = punctStats(rows);
    if (!s.total) { host.innerHTML = ""; return; }
    var seg = function (cls, n) { return n ? '<span class="punct-seg ' + cls + '" style="flex:' + n + ';" title="' + n + '"></span>' : ""; };
    host.innerHTML = '<div class="card punct-card">' +
      '<div class="punct-head"><h3>Ponctualité des commandes</h3><span class="text-sm text-faint">sur ' + DB.fmtNum(s.total) + ' commande' + (s.total > 1 ? 's' : '') + ' classée' + (s.total > 1 ? 's' : '') + ' (' + s.rows.length + ' entrée' + (s.rows.length > 1 ? 's' : '') + ')</span></div>' +
      '<div class="punct-bar">' + seg("punct-early", s.avance) + seg("punct-ontime", s.alh) + seg("punct-late", s.ret) + '</div>' +
      '<div class="punct-legend"><span class="punct-leg"><span class="punct-dot punct-early"></span>En avance</span><span class="punct-leg"><span class="punct-dot punct-ontime"></span>À l\'heure</span><span class="punct-leg"><span class="punct-dot punct-late"></span>En retard</span></div>' +
    '</div>';
  }

  // Lignes « barre segmentée 100 % » (avance / heure / retard) pour un classement par entrepôt ou livreur.
  function punctStackRows(list) {
    var seg = function (cls, n, label) { return n ? '<span class="punct-seg ' + cls + '" style="flex:' + n + ';" title="' + label + ' : ' + n + '"></span>' : ""; };
    return list.map(function (g) {
      var t = g.avance + g.alh + g.ret;
      var tauxRet = t ? g.ret / t * 100 : 0;
      var cls = tauxRet >= 5 ? "badge-danger" : (tauxRet >= 2 ? "badge-warning" : "badge-success");
      return '<div class="pc-row"><span class="pc-label" title="' + LM.escapeHtml(g.label) + '">' + LM.escapeHtml(g.label) + '</span>' +
        '<div class="punct-bar pc-bar">' + seg("punct-early", g.avance, "En avance") + seg("punct-ontime", g.alh, "À l'heure") + seg("punct-late", g.ret, "En retard") + '</div>' +
        '<span class="badge ' + cls + ' pc-badge" title="Part de commandes en retard">' + fmtPct(tauxRet) + ' retard</span>' +
        '<span class="pc-n text-faint">' + DB.fmtNum(t) + '</span></div>';
    }).join("");
  }

  // Analyse des retards signalés (page Retards) sur un ensemble d'entrées : une ligne par client en
  // retard, puis temps de retard, distance du client, jour de la semaine et motifs. Partagée par les
  // graphiques de la page et par l'export PDF pour que les deux affichent exactement les mêmes chiffres.
  function retardAnalysis(rows) {
    var details = [];
    rows.forEach(function (r) {
      var ret = DB.retardPourLivraison(r.id);
      if (!ret || ret.aucunRetard) return;
      (ret.clients || []).forEach(function (c) { details.push({ row: r, clientId: c.clientId, temps: (c.tempsRetard != null && isFinite(Number(c.tempsRetard))) ? Number(c.tempsRetard) : null, justifs: Array.isArray(c.justifications) ? c.justifications : [], badge: c.temporaliteBadge || "" }); });
    });
    var A = { details: details };
    var withT = details.filter(function (x) { return x.temps != null; });
    A.avg = withT.length ? Math.round(withT.reduce(function (a, x) { return a + x.temps; }, 0) / withT.length) : null;
    A.max = withT.length ? Math.max.apply(null, withT.map(function (x) { return x.temps; })) : null;
    var perClient = {};
    details.forEach(function (x) { perClient[x.clientId] = (perClient[x.clientId] || 0) + 1; });
    A.nbClients = Object.keys(perClient).length;
    A.nbRecid = Object.keys(perClient).filter(function (k) { return perClient[k] >= 2; }).length;

    var tr = [["≤ 10 min", 0, 10], ["11–20 min", 11, 20], ["21–30 min", 21, 30], ["31–60 min", 31, 60], ["> 60 min", 61, Infinity]];
    A.trLabels = tr.map(function (b) { return b[0]; });
    A.trCounts = tr.map(function (b) { return withT.filter(function (x) { return x.temps >= b[1] && x.temps <= b[2]; }).length; });
    if (details.length - withT.length) { A.trLabels.push("Non renseigné"); A.trCounts.push(details.length - withT.length); }

    var dist = [["< 5 km", 0, 5], ["5–10 km", 5, 10], ["10–20 km", 10, 20], ["≥ 20 km", 20, Infinity]];
    A.distLabels = dist.map(function (b) { return b[0]; });
    A.distCounts = dist.map(function () { return 0; });
    var dUnknown = 0;
    details.forEach(function (x) {
      var c = DB.get("clients", x.clientId);
      var km = c && c.distanceKm !== "" && c.distanceKm != null ? Number(c.distanceKm) : NaN;
      if (!isFinite(km)) { dUnknown++; return; }
      for (var i = 0; i < dist.length; i++) { if (km >= dist[i][1] && km < dist[i][2]) { A.distCounts[i]++; break; } }
    });
    if (dUnknown) { A.distLabels.push("Non renseignée"); A.distCounts.push(dUnknown); }

    var JN = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];
    var wdLiv = {}, wdRet = {};
    rows.forEach(function (r) {
      var k = new Date(r.date + "T12:00:00").getDay();
      wdLiv[k] = (wdLiv[k] || 0) + (Number(r.nbLivraisons) || 0);
      wdRet[k] = (wdRet[k] || 0) + sumRetard([r]);
    });
    var order = [1, 2, 3, 4, 5, 6, 0].filter(function (k) { return wdLiv[k]; });
    A.wdLabels = order.map(function (k) { return JN[k]; });
    A.wdValues = order.map(function (k) { return Math.round((wdRet[k] || 0) / wdLiv[k] * 1000) / 10; });

    var motifs = {};
    details.forEach(function (x) { x.justifs.forEach(function (k) { motifs[k] = (motifs[k] || 0) + 1; }); });
    A.motifs = Object.keys(motifs).map(function (k) { return { label: DB.listeLabel("motifsRetard", k) || "Justificatif supprimé", n: motifs[k] }; }).sort(function (a, b) { return b.n - a.n; });
    A.badge = badgeStats(details);
    A.badgeKnown = details.filter(function (x) { return !!x.badge; }).length;
    return A;
  }

  // Temporalité pour badger (liste de référence "temporalitesBadge") : nombre de clients en retard
  // et retard moyen pour chaque valeur (dans l'ordre de la liste), puis « Non renseignée ».
  function badgeStats(details) {
    var order = DB.listeItems("temporalitesBadge").map(function (it) { return it.key; });
    var seen = {};
    details.forEach(function (x) { if (x.badge && order.indexOf(x.badge) === -1 && !seen[x.badge]) { seen[x.badge] = true; order.push(x.badge); } });
    var out = order.map(function (k) {
      var g = details.filter(function (x) { return x.badge === k; });
      return badgeGroup(k, DB.listeLabel("temporalitesBadge", k) || "Valeur supprimée", g);
    });
    var none = details.filter(function (x) { return !x.badge; });
    if (none.length) out.push(badgeGroup("", "Non renseignée", none));
    return out;
  }
  function badgeGroup(key, label, g) {
    var withT = g.filter(function (x) { return x.temps != null; });
    return { key: key, label: label, n: g.length, avg: withT.length ? Math.round(withT.reduce(function (a, x) { return a + x.temps; }, 0) / withT.length) : null, max: withT.length ? Math.max.apply(null, withT.map(function (x) { return x.temps; })) : null };
  }
  LM.badgeStats = badgeStats;

  LM.retardAnalysis = retardAnalysis;

  // Ponctualité regroupée par entrepôt et par livreur (entrées dont la ponctualité est renseignée).
  function punctGroups(rows) {
    var s = punctStats(rows);
    var byEnt = {}, byLiv = {};
    s.rows.forEach(function (r) {
      var ret = sumRetard([r]);
      var add = function (map, k, label) {
        var g = map[k] = map[k] || { label: label, avance: 0, alh: 0, ret: 0 };
        g.avance += Number(r.nbEnAvance) || 0; g.alh += Number(r.nbALHeure) || 0; g.ret += ret;
      };
      add(byEnt, entrepotKey(r), entrepotLabel(r));
      add(byLiv, livreurKey(r), livreurLabel(r));
    });
    var tot = function (g) { return g.avance + g.alh + g.ret; };
    var rate = function (g) { return tot(g) ? g.ret / tot(g) : 0; };
    var sorter = function (a, b) { return (rate(b) - rate(a)) || (tot(b) - tot(a)); };
    var ents = Object.keys(byEnt).map(function (k) { return byEnt[k]; }).filter(function (g) { return tot(g) > 0; }).sort(sorter);
    var livs = Object.keys(byLiv).map(function (k) { return byLiv[k]; }).filter(function (g) { return tot(g) > 0; }).sort(sorter);
    return { stats: s, ents: ents, livs: livs };
  }

  function renderPunctCharts(rows) {
    var host = document.getElementById("punctCharts");
    if (!host) return;
    var s = punctStats(rows);
    var A = retardAnalysis(rows);
    var details = A.details;

    if (!s.total && !details.length) {
      host.innerHTML = '<div class="card punct-card"><h3>Ponctualité &amp; retards</h3><p class="text-sm text-faint" style="margin:0;">Renseignez « En avance » et « À l\'heure » dans la saisie manuelle, et gérez les retards depuis la page Retards, pour voir ici les graphiques de ponctualité.</p></div>';
      return;
    }
    var C = punctColors();
    var html = '<div class="card-header" style="margin:4px 0 12px;"><div><h2 style="margin:0;">Ponctualité &amp; retards</h2><p class="text-sm" style="margin:2px 0 0;">Basé sur les commandes classées (en avance / à l\'heure) et sur les retards signalés de la période.</p></div></div>';

    if (s.total) {
      html += '<div class="grid grid-2">' +
        '<div class="card"><h3>Ponctualité par jour</h3><p class="text-sm">Commandes en avance, à l\'heure et en retard.</p><div id="chartPunctDay" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Répartition de la ponctualité</h3><p class="text-sm">Part de chaque catégorie sur la période.</p><div id="chartPunctDonut" style="margin-top:10px;"></div></div>' +
      '</div>';
      var G = punctGroups(rows);
      var livBig = G.livs.filter(function (g) { return g.avance + g.alh + g.ret >= 10; });
      var livList = (livBig.length ? livBig : G.livs).slice(0, 8);
      html += '<div class="grid grid-2">' +
        '<div class="card"><h3>Ponctualité par entrepôt</h3><p class="text-sm">Du plus au moins en retard · nombre de commandes classées à droite.</p><div class="pc-list" style="margin-top:10px;">' + punctStackRows(G.ents) + '</div></div>' +
        '<div class="card"><h3>Ponctualité par livreur</h3><p class="text-sm">' + (livBig.length ? "Livreurs avec au moins 10 commandes classées, du plus au moins en retard." : "Du plus au moins en retard (peu de commandes classées).") + '</p><div class="pc-list" style="margin-top:10px;">' + punctStackRows(livList) + '</div></div>' +
      '</div>';
    }

    if (details.length) {
      html += '<div class="card-header" style="margin:4px 0 12px;"><div><h3 style="margin:0;">Analyse des retards</h3><p class="text-sm" style="margin:2px 0 0;">Temps de retard, motifs, distance des clients et jours de la semaine.</p></div></div>' +
        '<div class="grid grid-4" id="retKpis" style="margin-bottom:22px;"></div>' +
        '<div class="grid grid-2">' +
          '<div class="card"><h3>Temps de retard</h3><p class="text-sm">Nombre de clients en retard par tranche de durée.</p><div id="chartRetTemps" style="margin-top:10px;"></div></div>' +
          '<div class="card"><h3>Retards selon la distance du client</h3><p class="text-sm">Distance du client à l\'entrepôt (fiche client).</p><div id="chartRetDist" style="margin-top:10px;"></div></div>' +
        '</div>' +
        '<div class="grid grid-2">' +
          '<div class="card"><h3>Retards par jour de la semaine</h3><p class="text-sm">Part de livraisons en retard (retards signalés ÷ livraisons).</p><div id="chartRetWd" style="margin-top:10px;"></div></div>' +
          '<div class="card"><h3>Motifs de retard les plus fréquents</h3><p class="text-sm">Justificatifs saisis pour les clients en retard.</p><div id="retMotifs" style="margin-top:10px;"></div></div>' +
        '</div>' +
        '<div class="grid grid-2">' +
          '<div class="card"><h3>Temporalité pour badger</h3><p class="text-sm">Le livreur a-t-il badgé avant, pendant ou après le créneau ? (clients en retard)</p><div id="chartRetBadge" style="margin-top:10px;"></div></div>' +
          '<div class="card"><h3>Badgeage et temps de retard</h3><p class="text-sm">Répartition et retard moyen selon la temporalité de badgeage.</p><div id="retBadgeList" style="margin-top:10px;"></div></div>' +
        '</div>';
    }
    host.innerHTML = html;

    if (s.total) {
      var byDay = {};
      s.rows.forEach(function (r) {
        var d = byDay[r.date] = byDay[r.date] || { a: 0, h: 0, r: 0 };
        d.a += Number(r.nbEnAvance) || 0; d.h += Number(r.nbALHeure) || 0; d.r += sumRetard([r]);
      });
      var days = [];
      for (var d = new Date(period.start); d <= new Date(period.end); d.setDate(d.getDate() + 1)) days.push(d.toISOString().slice(0, 10));
      LMCharts.lineChart(document.getElementById("chartPunctDay"), {
        labels: days.map(function (iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); }),
        series: [
          { name: "En avance", color: C.early, data: days.map(function (iso) { return byDay[iso] ? byDay[iso].a : 0; }) },
          { name: "À l'heure", color: C.ontime, data: days.map(function (iso) { return byDay[iso] ? byDay[iso].h : 0; }) },
          { name: "En retard", color: C.late, data: days.map(function (iso) { return byDay[iso] ? byDay[iso].r : 0; }) }
        ],
        area: false, height: 260
      });
      LMCharts.donutChart(document.getElementById("chartPunctDonut"), {
        data: [{ label: "En avance", value: s.avance, color: C.early }, { label: "À l'heure", value: s.alh, color: C.ontime }, { label: "En retard", value: s.ret, color: C.late }],
        height: 240
      });
    }

    if (details.length) {
      document.getElementById("retKpis").innerHTML =
        kpi("clock", "Retard moyen", A.avg != null ? A.avg + " min" : "—") +
        kpi("alert", "Retard maximum", A.max != null ? A.max + " min" : "—") +
        kpi("clients", "Clients touchés", DB.fmtNum(A.nbClients)) +
        kpi("retard", "Clients en retard 2 fois ou plus", DB.fmtNum(A.nbRecid));
      LMCharts.barChart(document.getElementById("chartRetTemps"), { labels: A.trLabels, series: [{ name: "Clients en retard", color: C.late, data: A.trCounts }], height: 240 });
      LMCharts.barChart(document.getElementById("chartRetDist"), { labels: A.distLabels, series: [{ name: "Clients en retard", color: C.late, data: A.distCounts }], height: 240 });
      LMCharts.barChart(document.getElementById("chartRetWd"), {
        labels: A.wdLabels,
        series: [{ name: "Taux de retard", color: C.late, data: A.wdValues }],
        yFormat: function (v) { return (Math.round(v * 100) / 100).toLocaleString("fr-FR") + " %"; },
        height: 240
      });
      var mList = A.motifs.slice(0, 6);
      var mMax = mList.length ? mList[0].n : 1;
      document.getElementById("retMotifs").innerHTML = mList.length ? mList.map(function (m, i) {
        return '<div class="rk-row"><span class="rk-rank">' + (i + 1) + '</span><span class="rk-label">' + LM.escapeHtml(m.label) + '</span><span class="rk-bar"><span class="rk-bar-fill" style="width:' + Math.max(2, Math.round(m.n / mMax * 100)) + '%"></span></span><strong class="rk-val">' + m.n + '</strong></div>';
      }).join("") : '<p class="text-sm text-faint" style="margin:0;">Aucun justificatif renseigné sur cette période.</p>';
      var bHost = document.getElementById("retBadgeList");
      if (!A.badgeKnown) {
        document.getElementById("chartRetBadge").innerHTML = '<p class="text-sm text-faint" style="margin:0;">Aucune temporalité de badgeage renseignée sur cette période. Utilisez le cadre « Temporalité pour badger » dans Retards &gt; Gérer les retards.</p>';
        bHost.innerHTML = "";
      } else {
        LMCharts.barChart(document.getElementById("chartRetBadge"), { labels: A.badge.map(function (b) { return b.label; }), series: [{ name: "Clients en retard", color: C.late, data: A.badge.map(function (b) { return b.n; }) }], height: 240 });
        bHost.innerHTML = badgeListHtml(A.badge, details.length);
      }
    }
  }

  // Liste « Temporalité pour badger » : une ligne par valeur avec barre, effectif, part et retard moyen.
  function badgeListHtml(list, total) {
    var mx = Math.max.apply(null, list.map(function (b) { return b.n; }).concat([1]));
    return list.map(function (b) {
      return '<div class="rk-row"><span class="rk-label" style="flex:0 0 38%;">' + LM.escapeHtml(b.label) + '</span><span class="rk-bar"><span class="rk-bar-fill" style="width:' + (b.n ? Math.max(2, Math.round(b.n / mx * 100)) : 0) + '%"></span></span><strong class="rk-val" style="min-width:150px;text-align:right;">' + b.n + ' (' + (total ? Math.round(b.n / total * 100) : 0) + ' %)' + (b.avg != null ? ' · ' + b.avg + ' min' : '') + '</strong></div>';
    }).join("") + '<p class="text-sm text-faint" style="margin:8px 0 0;">Retard moyen en minutes indiqué à droite.</p>';
  }
  LM.badgeListHtml = badgeListHtml;

  // ------------------------------------------------------------------
  // Bacs, pires jours et distances (km saisis au journal)
  // ------------------------------------------------------------------
  var JOUR_COURT = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];
  function dayShort(iso) { return JOUR_COURT[new Date(iso + "T12:00:00").getDay()] + " " + DB.fmtDate(iso); }
  function r1(n) { return Math.round(n * 10) / 10; }
  function fmt1(n) { return r1(n).toLocaleString("fr-FR"); }
  function rkBar(pct) { return '<span class="rk-bar"><span class="rk-bar-fill" style="width:' + Math.max(2, Math.min(100, Math.round(pct))) + '%"></span></span>'; }
  function periodDays() {
    var out = [];
    for (var d = new Date(period.start); d <= new Date(period.end) && out.length < 800; d.setDate(d.getDate() + 1)) out.push(d.toISOString().slice(0, 10));
    return out;
  }

  // Cinq tranches de km de même largeur (arrondie à 5 km) couvrant les valeurs données. Partagée avec
  // la page Retards (LM.kmBins).
  function kmBins(values) {
    if (!values.length) return { labels: [], counts: [], step: 5, index: function () { return 0; } };
    var max = Math.max.apply(null, values);
    var step = Math.max(5, Math.ceil(max / 25) * 5);
    var labels = [], counts = [0, 0, 0, 0, 0];
    for (var i = 0; i < 5; i++) labels.push((i * step) + "–" + ((i + 1) * step) + " km");
    var index = function (v) { return Math.min(4, Math.floor(v / step)); };
    values.forEach(function (v) { counts[index(v)]++; });
    return { labels: labels, counts: counts, step: step, index: index };
  }
  LM.kmBins = kmBins;

  // Une ligne par livreur et par jour : les entrées de la journée (tous entrepôts) sont additionnées.
  function livreurDays(rows) {
    var map = {};
    rows.forEach(function (r) {
      if (!r.livreurId && !r.livreurNom) return;
      var k = livreurKey(r) + "|" + r.date;
      var g = map[k] = map[k] || { label: livreurLabel(r), date: r.date, bacs: 0, km: 0, liv: 0, ents: {} };
      g.bacs += Number(r.nbBacs) || 0; g.km += Number(r.km) || 0; g.liv += Number(r.nbLivraisons) || 0;
      g.ents[entrepotLabel(r)] = true;
    });
    return Object.keys(map).map(function (k) { var g = map[k]; g.entLabels = Object.keys(g.ents).join(", "); return g; });
  }

  // Moyenne par jour de la semaine d'une valeur journalière { date: valeur }.
  function weekdayAverages(byDay) {
    var wd = {};
    Object.keys(byDay).forEach(function (d) {
      var k = new Date(d + "T12:00:00").getDay();
      if (!wd[k]) wd[k] = { sum: 0, nb: 0 };
      wd[k].sum += byDay[d]; wd[k].nb++;
    });
    var order = [1, 2, 3, 4, 5, 6, 0].filter(function (k) { return wd[k]; });
    return { labels: order.map(function (k) { return JOUR_COURT[k]; }), values: order.map(function (k) { return r1(wd[k].sum / wd[k].nb); }) };
  }

  function sortDesc(list, field) { return list.slice().sort(function (a, b) { return (b[field] - a[field]) || (a.date < b.date ? 1 : -1); }); }

  // --- Analyse des bacs ------------------------------------------------------------------
  function bacsAnalysis(rows) {
    var ld = livreurDays(rows).filter(function (g) { return g.bacs > 0; });
    var byDay = {};
    rows.forEach(function (r) { var b = Number(r.nbBacs) || 0; if (b > 0) byDay[r.date] = (byDay[r.date] || 0) + b; });
    var total = sumField(rows, "nbBacs"), liv = sumField(rows, "nbLivraisons");
    var nbJours = Object.keys(byDay).length;
    var A = { total: total, nbJours: nbJours, nbLivJours: ld.length, byDay: byDay };
    A.moyJour = nbJours ? total / nbJours : 0;
    A.moyLivJour = ld.length ? ld.reduce(function (a, g) { return a + g.bacs; }, 0) / ld.length : 0;
    A.parLivraison = liv ? total / liv : null;
    var desc = sortDesc(ld, "bacs");
    A.top = desc.slice(0, 5);
    A.bottom = desc.slice().reverse().slice(0, 5);
    A.max = desc.length ? desc[0] : null;
    A.min = desc.length ? desc[desc.length - 1] : null;
    var byLiv = {};
    ld.forEach(function (g) {
      var o = byLiv[g.label] = byLiv[g.label] || { label: g.label, days: 0, bacs: 0, max: 0 };
      o.days++; o.bacs += g.bacs; if (g.bacs > o.max) o.max = g.bacs;
    });
    A.livs = Object.keys(byLiv).map(function (k) { var o = byLiv[k]; o.avg = o.bacs / o.days; return o; }).sort(function (a, b) { return b.avg - a.avg; });
    A.wd = weekdayAverages(byDay);
    return A;
  }

  function renderBacsSection(rows) {
    var host = document.getElementById("bacsSection");
    if (!host) return;
    var A = bacsAnalysis(rows);
    if (!A.nbLivJours) { host.innerHTML = ""; return; }
    var sub = function (t) { return '<div class="kpi-trend flat">' + LM.escapeHtml(t) + '</div>'; };
    host.innerHTML =
      '<div class="card-header" style="margin:4px 0 12px;"><div><h2 style="margin:0;">Bacs livrés</h2><p class="text-sm" style="margin:2px 0 0;">Moyennes et records calculés par livreur et par jour (tous les entrepôts de la journée additionnés). Seuls les jours où des bacs ont été saisis comptent.</p></div></div>' +
      '<div class="grid grid-4" style="margin-bottom:22px;">' +
        kpi("box", "Moyenne de bacs par jour", fmt1(A.moyJour), sub("équipe entière · " + A.nbJours + " jour" + (A.nbJours > 1 ? "s" : ""))) +
        kpi("box", "Moyenne par livreur et par jour", fmt1(A.moyLivJour), sub(A.parLivraison != null ? fmt1(A.parLivraison) + " bac(s) par livraison" : "—")) +
        kpi("trend", "Plus haut total (livreur / jour)", DB.fmtNum(A.max.bacs), sub(A.max.label + " · " + DB.fmtDate(A.max.date))) +
        kpi("alert", "Plus bas total (livreur / jour)", DB.fmtNum(A.min.bacs), sub(A.min.label + " · " + DB.fmtDate(A.min.date))) +
      '</div>' +
      '<div class="grid grid-2">' +
        '<div class="card"><h3>Bacs par jour</h3><p class="text-sm">Total de l\'équipe, avec la moyenne de la période.</p><div id="chartBacsDay" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Moyenne de bacs par livreur et par jour</h3><p class="text-sm">Livreurs classés du plus au moins chargé en bacs.</p><div id="chartBacsLiv" style="margin-top:10px;"></div></div>' +
      '</div>' +
      '<div class="grid grid-2">' +
        '<div class="card"><h3>Bacs moyens par jour de la semaine</h3><p class="text-sm">Total de l\'équipe, moyenne sur les jours saisis.</p><div id="chartBacsWd" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Records de bacs (livreur / jour)</h3><p class="text-sm">Total d\'un livreur sur sa journée.</p>' +
          '<div class="rk-grid" style="grid-template-columns:1fr 1fr;"><div><h4 class="rk-title">Les plus hauts</h4>' + recordRows(A.top, "bacs", A.max.bacs, " bacs") + '</div>' +
          '<div><h4 class="rk-title">Les plus bas</h4>' + recordRows(A.bottom, "bacs", A.max.bacs, " bacs") + '</div></div></div>' +
      '</div>';
    var days = periodDays();
    LMCharts.lineChart(document.getElementById("chartBacsDay"), {
      labels: days.map(function (iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); }),
      series: [{ name: "Bacs", data: days.map(function (d) { return A.byDay[d] || 0; }) }, { name: "Moyenne", color: "#9aa1b1", data: days.map(function () { return r1(A.moyJour); }) }],
      height: 240
    });
    var lv = A.livs.slice(0, 10);
    LMCharts.barChart(document.getElementById("chartBacsLiv"), { labels: lv.map(function (o) { return o.label; }), series: [{ name: "Moyenne de bacs / jour", data: lv.map(function (o) { return r1(o.avg); }) }], height: 240 });
    LMCharts.barChart(document.getElementById("chartBacsWd"), { labels: A.wd.labels, series: [{ name: "Bacs / jour", data: A.wd.values }], height: 240 });
  }

  // Lignes « livreur · date · valeur » pour les records.
  function recordRows(list, field, maxVal, unit) {
    if (!list.length) return '<p class="text-sm text-faint" style="margin:0;">Aucune donnée.</p>';
    return list.map(function (g, i) {
      return '<div class="rk-row"><span class="rk-rank">' + (i + 1) + '</span><span class="rk-label" style="min-width:0;flex:1 1 auto;">' + LM.escapeHtml(g.label) + ' <span class="text-faint">· ' + dayShort(g.date) + '</span></span>' + rkBar(maxVal ? g[field] / maxVal * 100 : 0) + '<strong class="rk-val" style="min-width:64px;">' + fmt1(g[field]) + unit + '</strong></div>';
    }).join("");
  }

  // --- Pires jours -----------------------------------------------------------------------
  function worstDaysAnalysis(rows) {
    var map = {};
    rows.forEach(function (r) {
      var d = map[r.date] = map[r.date] || { date: r.date, cmd: 0, bacs: 0, km: 0, ret: 0, pa: 0, ph: 0, pr: 0 };
      var rt = sumRetard([r]);
      d.cmd += Number(r.nbLivraisons) || 0; d.bacs += Number(r.nbBacs) || 0; d.km += Number(r.km) || 0; d.ret += rt;
      if (r.nbEnAvance != null || r.nbALHeure != null) { d.pa += Number(r.nbEnAvance) || 0; d.ph += Number(r.nbALHeure) || 0; d.pr += rt; }
    });
    var days = Object.keys(map).map(function (k) { return map[k]; }).filter(function (d) { return d.cmd > 0; });
    days.forEach(function (d) {
      d.taux = d.ret / d.cmd * 100;
      d.pt = d.pa + d.ph + d.pr;
      d.ponct = d.pt ? (d.pa + d.ph) / d.pt * 100 : null;
    });
    var W = { nbJours: days.length };
    var totCmd = days.reduce(function (a, d) { return a + d.cmd; }, 0), totRet = days.reduce(function (a, d) { return a + d.ret; }, 0);
    var withBacs = days.filter(function (d) { return d.bacs > 0; });
    var totPA = days.reduce(function (a, d) { return a + d.pa + d.ph; }, 0), totPT = days.reduce(function (a, d) { return a + d.pt; }, 0);
    W.avg = {
      cmd: days.length ? totCmd / days.length : 0,
      bacs: withBacs.length ? withBacs.reduce(function (a, d) { return a + d.bacs; }, 0) / withBacs.length : 0,
      ret: days.length ? totRet / days.length : 0,
      taux: totCmd ? totRet / totCmd * 100 : 0,
      ponct: totPT ? totPA / totPT * 100 : null
    };
    var asc = function (list, f) { return list.slice().sort(function (a, b) { return (a[f] - b[f]) || (b.cmd - a.cmd) || (a.date < b.date ? 1 : -1); }); };
    W.cmd = asc(days, "cmd").slice(0, 5);
    W.bacs = asc(withBacs, "bacs").slice(0, 5);
    W.ret = days.filter(function (d) { return d.ret > 0; }).sort(function (a, b) { return (b.ret - a.ret) || (b.taux - a.taux) || (a.date < b.date ? 1 : -1); }).slice(0, 5);
    W.taux = days.filter(function (d) { return d.ret > 0; }).sort(function (a, b) { return (b.taux - a.taux) || (b.ret - a.ret) || (a.date < b.date ? 1 : -1); }).slice(0, 5);
    W.ponct = days.filter(function (d) { return d.pt > 0; }).sort(function (a, b) { return (a.ponct - b.ponct) || (b.pt - a.pt) || (a.date < b.date ? 1 : -1); }).slice(0, 5);
    // Jours de la semaine les plus souvent présents dans ces classements (chaque date comptée une fois).
    var seen = {}, wdc = {};
    [W.cmd, W.bacs, W.ret, W.taux, W.ponct].forEach(function (l) { l.forEach(function (d) { if (!seen[d.date]) { seen[d.date] = true; var k = new Date(d.date + "T12:00:00").getDay(); wdc[k] = (wdc[k] || 0) + 1; } }); });
    W.weekdays = Object.keys(wdc).map(function (k) { return { label: JOUR_COURT[k], n: wdc[k] }; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 3);
    return W;
  }

  function gapTxt(v, avg) {
    if (!avg) return "";
    var p = Math.round((v / avg - 1) * 100);
    return (p > 0 ? "+" : (p < 0 ? "−" : "")) + Math.abs(p) + " % vs moyenne";
  }

  // Définition commune (page + PDF) des cinq classements de pires jours.
  function worstDayLists(W) {
    var pct = function (n) { return fmt1(n) + " %"; };
    return [
      { key: "cmd", title: "Moins de commandes", list: W.cmd, val: function (d) { return DB.fmtNum(d.cmd); }, num: function (d) { return d.cmd; },
        sub: function (d) { return gapTxt(d.cmd, W.avg.cmd) + " (moyenne " + DB.fmtNum(Math.round(W.avg.cmd)) + ")"; }, empty: "Aucun jour." },
      { key: "bacs", title: "Moins de bacs", list: W.bacs, val: function (d) { return DB.fmtNum(d.bacs); }, num: function (d) { return d.bacs; },
        sub: function (d) { return gapTxt(d.bacs, W.avg.bacs) + " (moyenne " + DB.fmtNum(Math.round(W.avg.bacs)) + ") · " + DB.fmtNum(d.cmd) + " commandes"; }, empty: "Aucun bac saisi." },
      { key: "ret", title: "Plus de retards", list: W.ret, val: function (d) { return DB.fmtNum(d.ret); }, num: function (d) { return d.ret; },
        sub: function (d) { return pct(d.taux) + " des " + DB.fmtNum(d.cmd) + " commandes (moyenne " + fmt1(W.avg.ret) + " / jour)"; }, empty: "Aucun retard signalé." },
      { key: "taux", title: "Plus fort taux de retard", list: W.taux, val: function (d) { return pct(d.taux); }, num: function (d) { return d.taux; },
        sub: function (d) { return d.ret + " retard" + (d.ret > 1 ? "s" : "") + " sur " + DB.fmtNum(d.cmd) + " commandes (moyenne " + pct(W.avg.taux) + ")"; }, empty: "Aucun retard signalé." },
      { key: "ponct", title: "Moins bonne ponctualité", list: W.ponct, val: function (d) { return pct(d.ponct); }, num: function (d) { return 100 - d.ponct; },
        sub: function (d) { return DB.fmtNum(d.pt) + " commandes classées, dont " + d.pr + " en retard" + (W.avg.ponct != null ? " (moyenne " + pct(W.avg.ponct) + ")" : ""); }, empty: "Ponctualité non renseignée." }
    ];
  }

  function renderWorstDays(rows) {
    var host = document.getElementById("worstDaysCard");
    if (!host) return;
    var W = worstDaysAnalysis(rows);
    if (!W.nbJours) { host.innerHTML = '<h3>Pires jours de la période</h3><p class="text-sm text-faint" style="margin:0;">Aucune livraison sur cette période.</p>'; return; }
    var lists = worstDayLists(W);
    host.innerHTML =
      '<div class="card-header"><div><h3 style="margin:0;">Pires jours de la période</h3><p class="text-sm" style="margin:2px 0 0;">Les 5 jours les plus faibles selon chaque critère, comparés à la moyenne des ' + W.nbJours + ' jour' + (W.nbJours > 1 ? 's' : '') + ' d\'activité.</p></div></div>' +
      '<div class="rk-grid">' + lists.map(function (L) {
        var max = L.list.length ? Math.max.apply(null, L.list.map(L.num)) : 1;
        return '<div><h4 class="rk-title">' + L.title + '</h4>' + (L.list.length ? L.list.map(function (d, i) {
          return '<div class="rk-row"><span class="rk-rank">' + (i + 1) + '</span><span class="rk-label">' + dayShort(d.date) + '</span>' + rkBar(max ? L.num(d) / max * 100 : 0) + '<strong class="rk-val">' + L.val(d) + '</strong></div>' +
            '<div class="text-sm text-faint" style="margin:-2px 0 6px 28px;">' + LM.escapeHtml(L.sub(d)) + '</div>';
        }).join("") : '<p class="text-sm text-faint" style="margin:0;">' + L.empty + '</p>') + '</div>';
      }).join("") + '</div>' +
      (W.weekdays.length ? '<p class="hint" style="margin-top:10px;">Jours de la semaine les plus souvent concernés : ' + W.weekdays.map(function (x) { return x.label + " (" + x.n + ")"; }).join(", ") + '.</p>' : '');
  }

  // --- Analyse des distances -------------------------------------------------------------
  function distanceAnalysis(rows) {
    var ld = livreurDays(rows).filter(function (g) { return g.km > 0; });
    var byDay = {};
    rows.forEach(function (r) { var k = Number(r.km) || 0; if (k > 0) byDay[r.date] = (byDay[r.date] || 0) + k; });
    var total = sumField(rows, "km"), liv = sumField(rows, "nbLivraisons"), bacs = sumField(rows, "nbBacs");
    var nbJours = Object.keys(byDay).length;
    var A = { total: total, nbJours: nbJours, nbLivJours: ld.length, byDay: byDay };
    A.moyJour = nbJours ? total / nbJours : 0;
    A.moyLivJour = ld.length ? ld.reduce(function (a, g) { return a + g.km; }, 0) / ld.length : 0;
    A.parLiv = liv ? total / liv : null;
    A.parBac = bacs ? total / bacs : null;
    var desc = sortDesc(ld, "km");
    A.top = desc.slice(0, 5); A.bottom = desc.slice().reverse().slice(0, 5);
    A.max = desc.length ? desc[0] : null; A.min = desc.length ? desc[desc.length - 1] : null;
    var group = function (labelFn, keyFn) {
      var m = {};
      rows.forEach(function (r) {
        if (!(Number(r.km) > 0)) return;
        var k = keyFn(r), g = m[k] = m[k] || { label: labelFn(r), km: 0, liv: 0, bacs: 0, days: {} };
        g.km += Number(r.km) || 0; g.liv += Number(r.nbLivraisons) || 0; g.bacs += Number(r.nbBacs) || 0; g.days[r.date] = true;
      });
      return Object.keys(m).map(function (k) {
        var g = m[k]; g.nbJ = Object.keys(g.days).length;
        g.kmJour = g.nbJ ? g.km / g.nbJ : 0; g.kmLiv = g.liv ? g.km / g.liv : null; g.kmBac = g.bacs ? g.km / g.bacs : null;
        return g;
      }).sort(function (a, b) { return b.km - a.km; });
    };
    A.livs = group(livreurLabel, livreurKey);
    A.ents = group(entrepotLabel, entrepotKey);
    A.bins = kmBins(ld.map(function (g) { return g.km; }));
    A.wd = weekdayAverages(byDay);
    return A;
  }

  function renderDistSection(rows) {
    var host = document.getElementById("distSection");
    if (!host) return;
    var A = distanceAnalysis(rows);
    if (!A.nbLivJours) { host.innerHTML = ""; return; }
    var sub = function (t) { return '<div class="kpi-trend flat">' + LM.escapeHtml(t) + '</div>'; };
    var tbl = function (list, firstLabel) {
      return '<div class="table-wrap" style="margin-top:10px;"><table><thead><tr><th>' + firstLabel + '</th><th class="num">Km</th><th class="num">Jours</th><th class="num">Km / jour</th><th class="num">Km / livraison</th><th class="num">Km / bac</th></tr></thead><tbody>' +
        list.map(function (g) {
          return '<tr><td>' + LM.escapeHtml(g.label) + '</td><td class="num">' + DB.fmtNum(Math.round(g.km)) + '</td><td class="num">' + g.nbJ + '</td><td class="num">' + fmt1(g.kmJour) + '</td><td class="num">' + (g.kmLiv != null ? fmt1(g.kmLiv) : "—") + '</td><td class="num">' + (g.kmBac != null ? fmt1(g.kmBac) : "—") + '</td></tr>';
        }).join("") + '</tbody></table></div>';
    };
    host.innerHTML =
      '<div class="card-header" style="margin:4px 0 12px;"><div><h2 style="margin:0;">Distances parcourues</h2><p class="text-sm" style="margin:2px 0 0;">Basé sur les kilomètres saisis au journal des livraisons (ils incluent les tournées des clients en retard). Seuls les jours avec des km saisis comptent.</p></div></div>' +
      '<div class="grid grid-4" style="margin-bottom:22px;">' +
        kpi("zones", "Km moyens par jour", fmt1(A.moyJour), sub("équipe entière · " + DB.fmtNum(Math.round(A.total)) + " km au total")) +
        kpi("zones", "Km moyens par livreur et par jour", fmt1(A.moyLivJour), sub(A.nbLivJours + " journée(s) de livreur")) +
        kpi("truck", "Km par livraison", A.parLiv != null ? fmt1(A.parLiv) : "—", sub("km parcourus ÷ livraisons")) +
        kpi("box", "Km par bac", A.parBac != null ? fmt1(A.parBac) : "—", sub("km parcourus ÷ bacs livrés")) +
      '</div>' +
      '<div class="grid grid-2">' +
        '<div class="card"><h3>Km par jour</h3><p class="text-sm">Total de l\'équipe, avec la moyenne de la période.</p><div id="chartKmDay" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Km par entrepôt</h3><p class="text-sm">Kilomètres parcourus au départ de chaque site.</p><div id="chartKmEnt" style="margin-top:10px;"></div></div>' +
      '</div>' +
      '<div class="grid grid-2">' +
        '<div class="card"><h3>Répartition des journées par distance</h3><p class="text-sm">Nombre de journées de livreur par tranche de km parcourus.</p><div id="chartKmBins" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Km moyens par jour de la semaine</h3><p class="text-sm">Total de l\'équipe, moyenne sur les jours saisis.</p><div id="chartKmWd" style="margin-top:10px;"></div></div>' +
      '</div>' +
      '<div class="grid grid-2">' +
        '<div class="card"><h3>Efficacité des tournées par livreur</h3><p class="text-sm">Du plus au moins de km parcourus.</p>' + tbl(A.livs.slice(0, 12), "Livreur") + '</div>' +
        '<div class="card"><h3>Efficacité des tournées par entrepôt</h3><p class="text-sm">Km rapportés au nombre de livraisons et de bacs.</p>' + tbl(A.ents, "Entrepôt") + '</div>' +
      '</div>' +
      '<div class="card"><h3>Records de distance (livreur / jour)</h3><p class="text-sm">Km d\'un livreur sur sa journée.</p>' +
        '<div class="rk-grid" style="grid-template-columns:1fr 1fr;"><div><h4 class="rk-title">Les plus longues journées</h4>' + recordRows(A.top, "km", A.max.km, " km") + '</div>' +
        '<div><h4 class="rk-title">Les plus courtes journées</h4>' + recordRows(A.bottom, "km", A.max.km, " km") + '</div></div></div>';
    var days = periodDays();
    LMCharts.lineChart(document.getElementById("chartKmDay"), {
      labels: days.map(function (iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); }),
      series: [{ name: "Km", data: days.map(function (d) { return r1(A.byDay[d] || 0); }) }, { name: "Moyenne", color: "#9aa1b1", data: days.map(function () { return r1(A.moyJour); }) }],
      height: 240
    });
    LMCharts.barChart(document.getElementById("chartKmEnt"), { labels: A.ents.map(function (g) { return g.label; }), series: [{ name: "Km", data: A.ents.map(function (g) { return Math.round(g.km); }) }], height: 240 });
    LMCharts.barChart(document.getElementById("chartKmBins"), { labels: A.bins.labels, series: [{ name: "Journées de livreur", data: A.bins.counts }], height: 240 });
    LMCharts.barChart(document.getElementById("chartKmWd"), { labels: A.wd.labels, series: [{ name: "Km / jour", data: A.wd.values }], height: 240 });
  }

  // ------------------------------------------------------------------
  // Graphiques
  // ------------------------------------------------------------------
  function entrepotLabel(r) { return r.entrepotId ? (DB.entrepotNom(r.entrepotId) || r.entrepotNom || "Entrepôt inconnu") : (r.entrepotNom || "Non renseigné"); }
  function entrepotKey(r) { return r.entrepotId || ("n:" + DB.normalizeStr(r.entrepotNom || "")); }
  function livreurLabel(r) { return r.livreurId ? (DB.livreurNom(r.livreurId) || r.livreurNom || "Livreur inconnu") : (r.livreurNom || "Non renseigné"); }
  function livreurKey(r) { return r.livreurId || ("n:" + DB.normalizeStr(r.livreurNom || "")); }

  function renderCharts() {
    var rows = livraisonsInRange(period.start, period.end);

    // Ligne : livraisons par jour
    var byDay = {};
    rows.forEach(function (r) { byDay[r.date] = (byDay[r.date] || 0) + (Number(r.nbLivraisons) || 0); });
    var days = [];
    var d0 = new Date(period.start), d1 = new Date(period.end);
    for (var d = new Date(d0); d <= d1; d.setDate(d.getDate() + 1)) days.push(d.toISOString().slice(0, 10));
    var lineLabels = days.map(function (iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); });
    var lineData = days.map(function (iso) { return byDay[iso] || 0; });
    LMCharts.lineChart(document.getElementById("chartLine"), {
      labels: lineLabels, series: [{ name: "Livraisons", data: lineData }], height: 260
    });

    // Barres groupées par entrepôt : livraisons vs bacs
    var byEnt = {};
    rows.forEach(function (r) {
      var k = entrepotKey(r);
      if (!byEnt[k]) byEnt[k] = { label: entrepotLabel(r), liv: 0, bacs: 0 };
      byEnt[k].liv += Number(r.nbLivraisons) || 0;
      byEnt[k].bacs += Number(r.nbBacs) || 0;
    });
    var entList = Object.keys(byEnt).map(function (k) { return byEnt[k]; }).sort(function (a, b) { return b.liv - a.liv; });
    LMCharts.barChart(document.getElementById("chartBarEnt"), {
      labels: entList.map(function (e) { return e.label; }),
      series: [
        { name: "Livraisons", data: entList.map(function (e) { return e.liv; }) },
        { name: "Bacs", data: entList.map(function (e) { return e.bacs; }) }
      ],
      height: 260
    });

    // Donut : répartition des livraisons par entrepôt
    LMCharts.donutChart(document.getElementById("chartDonut"), {
      data: entList.map(function (e) { return { label: e.label, value: e.liv }; }),
      height: 240
    });

    // Top livreurs
    var byLiv = {};
    rows.forEach(function (r) {
      var k = livreurKey(r);
      if (!byLiv[k]) byLiv[k] = { label: livreurLabel(r), liv: 0 };
      byLiv[k].liv += Number(r.nbLivraisons) || 0;
    });
    var livList = Object.keys(byLiv).map(function (k) { return byLiv[k]; }).sort(function (a, b) { return b.liv - a.liv; }).slice(0, 8);
    LMCharts.barChart(document.getElementById("chartBarLiv"), {
      labels: livList.map(function (l) { return l.label; }),
      series: [{ name: "Livraisons", data: livList.map(function (l) { return l.liv; }) }],
      height: 260
    });

    renderPunctCharts(rows);
    renderBacsSection(rows);
    renderDistSection(rows);
    renderRankings();
    renderWorstDays(rows);
  }

  // Export Excel de la période : journal détaillé + synthèses par entrepôt et par livreur.
  function exportAnalyseXlsx() {
    var rows = livraisonsInRange(period.start, period.end).slice().sort(function (a, b) { return a.date.localeCompare(b.date); });
    if (!rows.length) { LM.toast("Aucune livraison sur cette période à exporter.", "danger"); return; }
    var journal = [["Date", "Entrepôt", "Livreur", "Livraisons", "Bacs", "Km", "En avance", "À l'heure", "Retards signalés", "Incidents", "Client", "Adresse", "Code postal", "Ville", "Tournée", "Séquence", "Source", "Commentaire"]];
    var byEnt = {}, byLiv = {};
    rows.forEach(function (r) {
      var ret = sumRetard([r]);
      journal.push([r.date, entrepotLabel(r), livreurLabel(r), Number(r.nbLivraisons) || 0, Number(r.nbBacs) || 0, Number(r.km) || 0, r.nbEnAvance != null ? Number(r.nbEnAvance) || 0 : "", r.nbALHeure != null ? Number(r.nbALHeure) || 0 : "", ret, Number(r.incidents) || 0, r.client || "", r.adresse || "", r.codePostal || "", r.ville || "", r.tournee || "", r.sequence || "", r.source || "", r.commentaire || ""]);
      var ke = entrepotKey(r), kl = livreurKey(r);
      var e = byEnt[ke] = byEnt[ke] || { label: entrepotLabel(r), liv: 0, bacs: 0, km: 0, ret: 0, av: 0, ah: 0, retC: 0 };
      var l = byLiv[kl] = byLiv[kl] || { label: livreurLabel(r), liv: 0, bacs: 0, km: 0, ret: 0, av: 0, ah: 0, retC: 0, days: {} };
      [e, l].forEach(function (g) { g.liv += Number(r.nbLivraisons) || 0; g.bacs += Number(r.nbBacs) || 0; g.km += Number(r.km) || 0; g.ret += ret;
        if (r.nbEnAvance != null || r.nbALHeure != null) { g.av += Number(r.nbEnAvance) || 0; g.ah += Number(r.nbALHeure) || 0; g.retC += ret; }
      });
      l.days[r.date] = true;
    });
    var ponctPct = function (g) { var t = g.av + g.ah + g.retC; return t ? Math.round((g.av + g.ah) / t * 1000) / 10 : ""; };
    var sEnt = [["Entrepôt", "Livraisons", "Bacs", "Km", "Retards signalés", "Taux de retard (%)", "En avance", "À l'heure", "Ponctualité (%)"]];
    Object.keys(byEnt).map(function (k) { return byEnt[k]; }).sort(function (a, b) { return b.liv - a.liv; }).forEach(function (g) {
      sEnt.push([g.label, g.liv, g.bacs, Math.round(g.km * 10) / 10, g.ret, g.liv ? Math.round(g.ret / g.liv * 1000) / 10 : 0, g.av, g.ah, ponctPct(g)]);
    });
    var sLiv = [["Livreur", "Jours travaillés", "Livraisons", "Bacs", "Km", "Retards signalés", "Bacs / jour", "En avance", "À l'heure", "Ponctualité (%)"]];
    Object.keys(byLiv).map(function (k) { return byLiv[k]; }).sort(function (a, b) { return b.liv - a.liv; }).forEach(function (g) {
      var nj = Object.keys(g.days).length;
      sLiv.push([g.label, nj, g.liv, g.bacs, Math.round(g.km * 10) / 10, g.ret, nj ? Math.round(g.bacs / nj * 10) / 10 : 0, g.av, g.ah, ponctPct(g)]);
    });
    XLSXLite.downloadWorkbook("livraisons_" + period.start + "_" + period.end + ".xlsx", [
      { name: "Journal", rows: journal, widths: [12, 22, 22, 11, 8, 8, 14, 10, 24, 30, 11, 16, 12, 10, 10, 30] },
      { name: "Par entrepôt", rows: sEnt, widths: [26, 12, 10, 10, 16, 18, 12, 12, 16] },
      { name: "Par livreur", rows: sLiv, widths: [26, 16, 12, 10, 10, 16, 12, 12, 12, 16] }
    ]);
    LM.toast("Export Excel téléchargé (" + rows.length + " ligne(s)).", "success");
  }

  // Classements de la période : jours les plus chargés, charge moyenne par jour de la semaine et
  // entrepôts « en difficulté » (taux de retards et incidents rapportés au volume).
  function renderRankings() {
    var host = document.getElementById("rankingsCard");
    if (!host) return;
    var rows = livraisonsInRange(period.start, period.end);
    if (!rows.length) {
      host.innerHTML = '<h3>Classements de la période</h3><p class="text-sm text-faint" style="margin:0;">Aucune livraison sur cette période.</p>';
      return;
    }
    var byDay = {};
    rows.forEach(function (r) { byDay[r.date] = (byDay[r.date] || 0) + (Number(r.nbLivraisons) || 0); });
    var days = Object.keys(byDay).map(function (d) { return { date: d, n: byDay[d] }; }).sort(function (a, b) { return b.n - a.n; });
    var top = days.slice(0, 5);
    var maxTop = top.length ? top[0].n : 1;

    var JN = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
    var wd = {};
    days.forEach(function (d) {
      var k = new Date(d.date + "T12:00:00").getDay();
      if (!wd[k]) wd[k] = { sum: 0, nb: 0 };
      wd[k].sum += d.n; wd[k].nb++;
    });
    var wdList = [1, 2, 3, 4, 5, 6, 0].filter(function (k) { return wd[k]; }).map(function (k) { return { label: JN[k], avg: wd[k].sum / wd[k].nb, nb: wd[k].nb }; });
    var maxAvg = wdList.reduce(function (m, x) { return Math.max(m, x.avg); }, 1);

    var byEnt = {};
    rows.forEach(function (r) {
      var k = entrepotKey(r);
      if (!byEnt[k]) byEnt[k] = { label: entrepotLabel(r), liv: 0, ret: 0, inc: 0 };
      byEnt[k].liv += Number(r.nbLivraisons) || 0;
      byEnt[k].ret += sumRetard([r]);
      byEnt[k].inc += Number(r.incidents) || 0;
    });
    var ents = Object.keys(byEnt).map(function (k) { var e = byEnt[k]; e.taux = e.liv ? (e.ret / e.liv) * 100 : 0; return e; })
      .sort(function (a, b) { return (b.taux - a.taux) || (b.inc - a.inc) || (b.liv - a.liv); });

    function bar(pct) { return '<span class="rk-bar"><span class="rk-bar-fill" style="width:' + Math.max(2, Math.round(pct)) + '%"></span></span>'; }
    host.innerHTML =
      '<div class="card-header"><div><h3 style="margin:0;">Classements de la période</h3><p class="text-sm" style="margin:2px 0 0;">Où la charge se concentre et où les difficultés apparaissent.</p></div></div>' +
      '<div class="rk-grid">' +
        '<div><h4 class="rk-title">Jours les plus chargés</h4>' + top.map(function (d, i) {
          return '<div class="rk-row"><span class="rk-rank">' + (i + 1) + '</span><span class="rk-label">' + JN[new Date(d.date + "T12:00:00").getDay()].slice(0, 3) + ' ' + DB.fmtDate(d.date) + '</span>' + bar(d.n / maxTop * 100) + '<strong class="rk-val">' + DB.fmtNum(d.n) + '</strong></div>';
        }).join("") + '</div>' +
        '<div><h4 class="rk-title">Charge moyenne par jour de la semaine</h4>' + wdList.map(function (x) {
          return '<div class="rk-row"><span class="rk-label rk-label-wd">' + x.label + '</span>' + bar(x.avg / maxAvg * 100) + '<strong class="rk-val">' + DB.fmtNum(Math.round(x.avg)) + '</strong></div>';
        }).join("") + '</div>' +
        '<div><h4 class="rk-title">Entrepôts en difficulté</h4>' + ents.slice(0, 5).map(function (e, i) {
          var cls = e.taux >= 5 ? "badge-danger" : (e.taux >= 2 ? "badge-warning" : "badge-success");
          return '<div class="rk-row"><span class="rk-rank">' + (i + 1) + '</span><span class="rk-label">' + LM.escapeHtml(e.label) + '</span><span class="badge ' + cls + '" title="Retards signalés / livraisons">' + e.taux.toFixed(1).replace(".", ",") + ' % retards</span>' + (e.inc ? '<span class="text-faint text-sm">' + DB.fmtNum(e.inc) + ' incident(s)</span>' : '') + '</div>';
        }).join("") + '<p class="hint" style="margin-top:6px;">Taux = retards signalés (page Retards) ÷ livraisons de la période.</p></div>' +
      '</div>';
  }

  // Annule un import : supprime toutes les lignes qu'il a créées.
  function undoImportBatch(id) {
    var data = DB.getData();
    var batch = data.importBatches.filter(function (b) { return b.id === id; })[0];
    data.livraisons = data.livraisons.filter(function (r) { return r.importBatchId !== id; });
    data.importBatches = data.importBatches.filter(function (b) { return b.id !== id; });
    DB.save();
    DB.logHistorique("Analyse", "suppression", "Annulation de l'import " + (batch ? batch.fichier : id) + (batch ? " (" + batch.nbLignes + " ligne(s))" : ""));
    if (lastImportBatchId === id) lastImportBatchId = null;
  }

  // Détection des doublons à l'import : une ligne est un doublon si le journal contient déjà une
  // ligne de même date, entrepôt, livreur, client, adresse, tournée et séquence. Contrôlé
  // seulement pour les lignes qui portent au moins une de ces informations d'identification.
  function recordSignature(r) {
    return [r.date, entrepotKey(r), livreurKey(r), DB.normalizeStr(r.client || ""), DB.normalizeStr(r.adresse || ""), DB.normalizeStr(r.codePostal || ""), DB.normalizeStr(r.tournee || ""), DB.normalizeStr(r.sequence || "")].join("|");
  }
  function recordHasIdentity(r) { return !!(r.client || r.adresse || r.sequence || r.tournee); }

  // Nombre de livraisons en retard sur un ensemble d'entrées, à partir des signalements liés
  // (page Retards), pas du champ générique "incidents" (voir DB.retardPourLivraison).
  function sumRetard(rows) {
    return rows.reduce(function (a, r) {
      var ret = DB.retardPourLivraison(r.id);
      return a + (ret ? (Number(ret.nbLivraisonsRetard) || 0) : 0);
    }, 0);
  }

  // ------------------------------------------------------------------
  // Export PDF : statistiques + détail du journal sur la période choisie, filtrables par
  // entrepôt, livreur et source (manuel / import / démo), avec sections activables.
  // ------------------------------------------------------------------
  var UNASSIGNED = "__non_attribue__";

  function openExportAnalysePdfModal() {
    var entrepots = DB.list("entrepots");
    var livreurs = DB.list("livreurs").slice().sort(function (a, b) { return DB.livreurNomComplet(a).localeCompare(DB.livreurNomComplet(b), "fr"); });
    var hasUnassignedEnt = DB.list("livraisons").some(function (r) { return !r.entrepotId; });
    var hasUnassignedLiv = DB.list("livraisons").some(function (r) { return !r.livreurId; });

    LM.openModal({
      title: "Exporter les statistiques en PDF",
      wide: true,
      bodyHtml:
        '<p class="text-sm text-faint" style="margin-top:0;">Générez un rapport PDF des statistiques de livraison, filtré par période, entrepôt, livreur et source.</p>' +
        '<div class="form-row">' +
          '<div class="field"><label>Du</label><input type="date" id="anaPdfStart" value="' + period.start + '" /></div>' +
          '<div class="field"><label>Au</label><input type="date" id="anaPdfEnd" value="' + period.end + '" /></div>' +
        '</div>' +
        '<div class="form-row">' +
          '<div class="field"><label>Entrepôts à inclure</label><select id="anaPdfEnt" multiple size="6">' +
            entrepots.map(function (e) { return '<option value="' + e.id + '" selected>' + LM.escapeHtml(e.nom) + '</option>'; }).join("") +
            (hasUnassignedEnt ? '<option value="' + UNASSIGNED + '" selected>Non reconnu / non renseigné</option>' : "") +
          '</select><div class="hint">Tous sélectionnés par défaut. Ctrl/Cmd + clic pour affiner.</div></div>' +
          '<div class="field"><label>Livreurs à inclure</label><select id="anaPdfLiv" multiple size="6">' +
            livreurs.map(function (l) { return '<option value="' + l.id + '" selected>' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</option>'; }).join("") +
            (hasUnassignedLiv ? '<option value="' + UNASSIGNED + '" selected>Non renseigné</option>' : "") +
          '</select><div class="hint">Tous sélectionnés par défaut. Ctrl/Cmd + clic pour affiner.</div></div>' +
        '</div>' +
        '<div class="field">' +
          '<label>Sources à inclure</label>' +
          Object.keys(SOURCE_BADGES).map(function (k) {
            return '<label class="checkbox-row" style="margin-bottom:8px;"><input type="checkbox" data-anapdfsource="' + k + '" checked /> ' + SOURCE_BADGES[k].label + '</label>';
          }).join("") +
        '</div>' +
        '<div class="field">' +
          '<label>Sections à inclure</label>' +
          [
            { key: "kpis", label: "Indicateurs clés (KPI, évolution vs période précédente)" },
            { key: "evolution", label: "Évolution par jour (courbes)" },
            { key: "ponctualite", label: "Ponctualité : en avance / à l'heure / en retard" },
            { key: "entrepots", label: "Répartition par entrepôt" },
            { key: "livreurs", label: "Top livreurs" },
            { key: "classements", label: "Classements de la période" },
            { key: "bacs", label: "Bacs livrés (moyennes, records livreur / jour)" },
            { key: "pires", label: "Pires jours de la période (commandes, bacs, retards, ponctualité)" },
            { key: "distances", label: "Distances parcourues (km du journal)" },
            { key: "retards", label: "Analyse des retards (temps, distance, motifs)" },
            { key: "controle", label: "Contrôle des imports" },
            { key: "detail", label: "Détail des entrées du journal" }
          ].map(function (s) {
            return '<label class="checkbox-row" style="margin-bottom:8px;"><input type="checkbox" data-anapdfsection="' + s.key + '" checked /> ' + s.label + '</label>';
          }).join("") +
        '</div>',
      footerHtml:
        '<button class="btn btn-secondary" id="cancelBtn">Annuler</button>' +
        '<button class="btn btn-pdf" id="anaPdfGo">' + LM.icon("file") + ' Générer le PDF</button>',
      onMount: function (modal) {
        modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
        modal.querySelector("#anaPdfGo").addEventListener("click", function () {
          var start = modal.querySelector("#anaPdfStart").value;
          var end = modal.querySelector("#anaPdfEnd").value;
          if (!start || !end || start > end) { LM.toast("Période invalide.", "danger"); return; }

          var entSelect = modal.querySelector("#anaPdfEnt");
          var entOpts = Array.prototype.slice.call(entSelect.selectedOptions);
          if (!entOpts.length) { LM.toast("Sélectionnez au moins un entrepôt.", "danger"); return; }
          var entSet = {}; entOpts.forEach(function (o) { entSet[o.value] = true; });
          var entTotal = entSelect.options.length;

          var livSelect = modal.querySelector("#anaPdfLiv");
          var livOpts = Array.prototype.slice.call(livSelect.selectedOptions);
          if (!livOpts.length) { LM.toast("Sélectionnez au moins un livreur.", "danger"); return; }
          var livSet = {}; livOpts.forEach(function (o) { livSet[o.value] = true; });
          var livTotal = livSelect.options.length;

          var sources = Array.prototype.slice.call(modal.querySelectorAll("[data-anapdfsource]"))
            .filter(function (cb) { return cb.checked; })
            .map(function (cb) { return cb.getAttribute("data-anapdfsource"); });
          if (!sources.length) { LM.toast("Sélectionnez au moins une source à inclure.", "danger"); return; }

          var sections = {};
          Array.prototype.slice.call(modal.querySelectorAll("[data-anapdfsection]")).forEach(function (cb) {
            sections[cb.getAttribute("data-anapdfsection")] = cb.checked;
          });
          if (!Object.keys(sections).some(function (k) { return sections[k]; })) { LM.toast("Sélectionnez au moins une section à inclure.", "danger"); return; }

          LM.closeModal();
          exportAnalysePdf({
            start: start, end: end,
            entSet: entSet, entTotal: entTotal, entAll: entTotal === entOpts.length,
            livSet: livSet, livTotal: livTotal, livAll: livTotal === livOpts.length,
            sources: sources, sourcesAll: sources.length === Object.keys(SOURCE_BADGES).length,
            sections: sections
          });
        });
      }
    });
  }

  function exportAnalysePdf(f) {
    var rows = livraisonsInRange(f.start, f.end).filter(function (r) {
      var entKey = r.entrepotId || UNASSIGNED;
      var livKey = r.livreurId || UNASSIGNED;
      if (!f.entSet[entKey]) return false;
      if (!f.livSet[livKey]) return false;
      if (f.sources.indexOf(r.source || "manuel") === -1) return false;
      return true;
    });
    // Période précédente de même durée (mêmes filtres) pour les évolutions des indicateurs.
    var nbJoursPeriode = DB.daysBetweenIso(f.start, f.end) + 1;
    var prevEnd = DB.isoAddDays(f.start, -1), prevStart = DB.isoAddDays(prevEnd, -(nbJoursPeriode - 1));
    var prevRows = livraisonsInRange(prevStart, prevEnd).filter(function (r) {
      return f.entSet[r.entrepotId || UNASSIGNED] && f.livSet[r.livreurId || UNASSIGNED] && f.sources.indexOf(r.source || "manuel") !== -1;
    });

    var periodeLabel = "Période : " + DB.fmtDate(f.start) + " → " + DB.fmtDate(f.end) + " (" + nbJoursPeriode + " jour" + (nbJoursPeriode > 1 ? "s" : "") + ")";
    var entLabel = f.entAll ? "Entrepôts : tous" : "Entrepôts : " + f.entTotal + " sur la sélection";
    var livLabel = f.livAll ? "Livreurs : tous" : "Livreurs : " + f.livTotal + " sur la sélection";
    var sourceLabel = "Sources : " + (f.sourcesAll ? "toutes" : f.sources.map(function (k) { return SOURCE_BADGES[k].label; }).join(", "));
    var subtitle = LM.escapeHtml(periodeLabel + "\n" + entLabel + " — " + livLabel + "\n" + sourceLabel);

    var nbLivraisons = sumField(rows, "nbLivraisons"), nbBacs = sumField(rows, "nbBacs"), km = sumField(rows, "km"), incidents = sumField(rows, "incidents"), retard = sumRetard(rows);
    var prevLiv = sumField(prevRows, "nbLivraisons"), prevBacs = sumField(prevRows, "nbBacs"), prevKm = sumField(prevRows, "km"), prevRetard = sumRetard(prevRows), prevInc = sumField(prevRows, "incidents");
    var COL = LM.PR_COL;
    function kp(label, value, sub) { return '<div class="pr-kpi"><div class="pr-kpi-label">' + label + '</div><div class="pr-kpi-value">' + value + '</div>' + (sub || "") + '</div>'; }
    function trendSub(cur, prev, badWhenUp) {
      if (!prev) return '<div class="pr-kpi-sub">Pas de période de référence</div>';
      var pct = Math.round((cur - prev) / prev * 100);
      if (!pct) return '<div class="pr-kpi-sub">= stable vs période précédente</div>';
      var good = badWhenUp ? pct < 0 : pct > 0;
      return '<div class="pr-kpi-sub ' + (good ? "up" : "down") + '">' + (pct > 0 ? "▲ +" : "▼ ") + pct + ' % vs période précédente</div>';
    }
    var ps = punctStats(rows), pp = punctStats(prevRows);
    var joursAvecDonnees = {}; rows.forEach(function (r) { joursAvecDonnees[r.date] = true; });
    var nbJoursData = Object.keys(joursAvecDonnees).length;

    function recTable(list, field) {
      if (!list.length) return '<p class="pr-desc">Aucune donnée.</p>';
      return '<table class="pr-table"><thead><tr><th>#</th><th>Livreur</th><th>Date</th><th class="num">' + (field === "km" ? "Km" : "Bacs") + '</th></tr></thead><tbody>' +
        list.map(function (g, i) { return '<tr><td>' + (i + 1) + '</td><td>' + LM.escapeHtml(g.label) + '</td><td>' + dayShort(g.date) + '</td><td class="num">' + (field === "km" ? fmt1(g[field]) : DB.fmtNum(g[field])) + '</td></tr>'; }).join("") + '</tbody></table>';
    }
    var body = "";

    if (f.sections.kpis) {
      body += '<div class="pr-kpis">' +
        kp("Livraisons", DB.fmtNum(nbLivraisons), trendSub(nbLivraisons, prevLiv, false)) +
        kp("Bacs livrés", DB.fmtNum(nbBacs), trendSub(nbBacs, prevBacs, false)) +
        kp("Kilomètres parcourus", DB.fmtNum(Math.round(km)), trendSub(km, prevKm, false)) +
        kp("Retards signalés", DB.fmtNum(retard), trendSub(retard, prevRetard, true)) +
        kp("Incidents signalés", DB.fmtNum(incidents), trendSub(incidents, prevInc, true)) +
      '</div>' +
      '<div class="pr-kpis">' +
        kp("Entrées du journal", DB.fmtNum(rows.length)) +
        kp("Jours avec données", DB.fmtNum(nbJoursData) + ' / ' + nbJoursPeriode) +
        kp("Moyenne livraisons / jour", nbJoursData ? (nbLivraisons / nbJoursData).toLocaleString("fr-FR", { maximumFractionDigits: 1 }) : "—") +
        kp("Taux de retard", nbLivraisons ? fmtPct(retard / nbLivraisons * 100) : "—", '<div class="pr-kpi-sub">retards signalés ÷ livraisons</div>') +
      '</div>';
      if (ps.total) {
        var shr = function (n) { return fmtPct(n / ps.total * 100); };
        var ptS = function (cur, prevN, inverse) {
          if (!pp.total) return '<div class="pr-kpi-sub">Pas de période de référence</div>';
          var d = Math.round((cur - prevN / pp.total * 100) * 10) / 10;
          if (!d) return '<div class="pr-kpi-sub">= stable vs période précédente</div>';
          var good = inverse ? d < 0 : d > 0;
          return '<div class="pr-kpi-sub ' + (good ? "up" : "down") + '">' + (d > 0 ? "▲ +" : "▼ ") + d.toLocaleString("fr-FR") + ' pt vs période précédente</div>';
        };
        body += '<div class="pr-kpis">' +
          kp("Livrées en avance", DB.fmtNum(ps.avance) + ' <span style="font-size:11px;color:#6b7280;">(' + shr(ps.avance) + ')</span>', ptS(ps.avance / ps.total * 100, pp.avance, false)) +
          kp("Livrées à l'heure", DB.fmtNum(ps.alh) + ' <span style="font-size:11px;color:#6b7280;">(' + shr(ps.alh) + ')</span>', ptS(ps.alh / ps.total * 100, pp.alh, false)) +
          kp("Livrées en retard", DB.fmtNum(ps.ret) + ' <span style="font-size:11px;color:#6b7280;">(' + shr(ps.ret) + ')</span>', ptS(ps.ret / ps.total * 100, pp.ret, true)) +
          kp("Taux de ponctualité", fmtPct((ps.avance + ps.alh) / ps.total * 100), '<div class="pr-kpi-sub">sur ' + DB.fmtNum(ps.total) + ' commandes classées</div>') +
        '</div>';
      }
    }

    // Jours de la période (pour les courbes)
    var days = [];
    for (var dd = f.start; dd <= f.end && days.length < 400; dd = DB.isoAddDays(dd, 1)) days.push(dd);
    var dayLabels = days.map(function (iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); });

    if (f.sections.evolution) {
      var byDay = {};
      rows.forEach(function (r) { var o = byDay[r.date] = byDay[r.date] || { l: 0, b: 0 }; o.l += Number(r.nbLivraisons) || 0; o.b += Number(r.nbBacs) || 0; });
      body += '<div class="pr-section-title">Évolution par jour</div>' +
        '<div class="pr-sub">Livraisons et bacs livrés par jour</div>' +
        LM.prColumns(dayLabels, [
          { name: "Livraisons", color: COL.primary, data: days.map(function (d) { return byDay[d] ? byDay[d].l : 0; }) },
          { name: "Bacs", color: "#0d8f80", data: days.map(function (d) { return byDay[d] ? byDay[d].b : 0; }) }
        ], { stacked: false });
    }

    if (f.sections.ponctualite) {
      body += '<div class="pr-section-title">Ponctualité des commandes</div>';
      if (!ps.total) {
        body += '<p class="pr-empty">Aucune commande classée (en avance / à l\'heure) sur cette période : renseignez ces champs dans la saisie manuelle.</p>';
      } else {
        var G = punctGroups(rows);
        body += LM.prStack([{ label: "Toutes commandes classées", parts: [{ value: ps.avance, color: COL.early, title: "En avance" }, { value: ps.alh, color: COL.ontime, title: "À l'heure" }, { value: ps.ret, color: COL.late, title: "En retard" }], text: DB.fmtNum(ps.total) }]) +
          '<div class="pr-legend"><span><i style="background:' + COL.early + ';"></i>En avance</span><span><i style="background:' + COL.ontime + ';"></i>À l\'heure</span><span><i style="background:' + COL.late + ';"></i>En retard</span></div>';
        var byDayP = {};
        ps.rows.forEach(function (r) { var o = byDayP[r.date] = byDayP[r.date] || { a: 0, h: 0, r: 0 }; o.a += Number(r.nbEnAvance) || 0; o.h += Number(r.nbALHeure) || 0; o.r += sumRetard([r]); });
        body += '<div class="pr-sub">Ponctualité par jour</div>' + LM.prColumns(dayLabels, [
          { name: "En avance", color: COL.early, data: days.map(function (d) { return byDayP[d] ? byDayP[d].a : 0; }) },
          { name: "À l'heure", color: COL.ontime, data: days.map(function (d) { return byDayP[d] ? byDayP[d].h : 0; }) },
          { name: "En retard", color: COL.late, data: days.map(function (d) { return byDayP[d] ? byDayP[d].r : 0; }) }
        ]);
        var punctTable = function (list, head) {
          return '<table class="pr-table"><thead><tr><th>' + head + '</th><th class="num">En avance</th><th class="num">À l\'heure</th><th class="num">En retard</th><th class="num">Classées</th><th class="num">Ponctualité</th></tr></thead><tbody>' +
            list.map(function (g) {
              var t = g.avance + g.alh + g.ret, taux = t ? (g.avance + g.alh) / t * 100 : 0;
              return '<tr><td>' + LM.escapeHtml(g.label) + '</td><td class="num">' + DB.fmtNum(g.avance) + '</td><td class="num">' + DB.fmtNum(g.alh) + '</td><td class="num">' + DB.fmtNum(g.ret) + '</td><td class="num">' + DB.fmtNum(t) + '</td>' +
                '<td class="num"><span class="pr-badge ' + (taux >= 98 ? "pr-badge-success" : (taux >= 95 ? "pr-badge-warning" : "pr-badge-danger")) + '">' + fmtPct(taux) + '</span></td></tr>';
            }).join("") + '</tbody></table>';
        };
        body += '<div class="pr-sub">Ponctualité par entrepôt</div>' + punctTable(G.ents, "Entrepôt") +
          '<div class="pr-sub">Ponctualité par livreur</div>' + punctTable(G.livs, "Livreur");
      }
    }

    if (f.sections.entrepots) {
      var byEnt = {};
      rows.forEach(function (r) {
        var k = entrepotKey(r);
        if (!byEnt[k]) byEnt[k] = { label: entrepotLabel(r), liv: 0, bacs: 0, km: 0, ret: 0 };
        byEnt[k].liv += Number(r.nbLivraisons) || 0;
        byEnt[k].bacs += Number(r.nbBacs) || 0;
        byEnt[k].km += Number(r.km) || 0;
        byEnt[k].ret += sumRetard([r]);
      });
      var entList = Object.keys(byEnt).map(function (k) { return byEnt[k]; }).sort(function (a, b) { return b.liv - a.liv; });
      body += '<div class="pr-section-title">Répartition par entrepôt</div>' +
        (entList.length ?
          LM.prBars(entList.map(function (e) { return { label: e.label, value: e.liv, text: DB.fmtNum(e.liv) + ' (' + (nbLivraisons ? fmtPct(e.liv / nbLivraisons * 100) : "—") + ')' }; })) +
          '<table class="pr-table"><thead><tr><th>Entrepôt</th><th class="num">Livraisons</th><th class="num">Part</th><th class="num">Bacs</th><th class="num">Km</th><th class="num">Retards</th><th class="num">Taux de retard</th></tr></thead><tbody>' +
            entList.map(function (e) { return '<tr><td>' + LM.escapeHtml(e.label) + '</td><td class="num">' + DB.fmtNum(e.liv) + '</td><td class="num">' + (nbLivraisons ? fmtPct(e.liv / nbLivraisons * 100) : "—") + '</td><td class="num">' + DB.fmtNum(e.bacs) + '</td><td class="num">' + DB.fmtNum(Math.round(e.km)) + '</td><td class="num">' + DB.fmtNum(e.ret) + '</td><td class="num">' + (e.liv ? fmtPct(e.ret / e.liv * 100) : "—") + '</td></tr>'; }).join("") +
          '</tbody></table>' : '<p class="pr-empty">Aucune donnée sur cette période.</p>');
    }

    if (f.sections.livreurs) {
      var byLiv = {};
      rows.forEach(function (r) {
        var k = livreurKey(r);
        if (!byLiv[k]) byLiv[k] = { label: livreurLabel(r), liv: 0, bacs: 0, km: 0, ret: 0, days: {} };
        byLiv[k].liv += Number(r.nbLivraisons) || 0;
        byLiv[k].bacs += Number(r.nbBacs) || 0;
        byLiv[k].km += Number(r.km) || 0;
        byLiv[k].ret += sumRetard([r]);
        byLiv[k].days[r.date] = true;
      });
      var livList = Object.keys(byLiv).map(function (k) { return byLiv[k]; }).sort(function (a, b) { return b.liv - a.liv; });
      body += '<div class="pr-section-title">Top livreurs</div>' +
        (livList.length ?
          LM.prBars(livList.slice(0, 10).map(function (l) { return { label: l.label, value: l.liv, text: DB.fmtNum(l.liv) }; })) +
          '<table class="pr-table"><thead><tr><th>Livreur</th><th class="num">Jours travaillés</th><th class="num">Livraisons</th><th class="num">Bacs</th><th class="num">Bacs / jour</th><th class="num">Km</th><th class="num">Retards</th></tr></thead><tbody>' +
            livList.map(function (l) {
              var nj = Object.keys(l.days).length;
              return '<tr><td>' + LM.escapeHtml(l.label) + '</td><td class="num">' + nj + '</td><td class="num">' + DB.fmtNum(l.liv) + '</td><td class="num">' + DB.fmtNum(l.bacs) + '</td><td class="num">' + (nj ? (l.bacs / nj).toLocaleString("fr-FR", { maximumFractionDigits: 1 }) : "—") + '</td><td class="num">' + DB.fmtNum(Math.round(l.km)) + '</td><td class="num">' + DB.fmtNum(l.ret) + '</td></tr>';
            }).join("") +
          '</tbody></table>' : '<p class="pr-empty">Aucune donnée sur cette période.</p>');
    }

    if (f.sections.classements) {
      body += '<div class="pr-section-title">Classements de la période</div>';
      if (!rows.length) {
        body += '<p class="pr-empty">Aucune livraison sur cette période.</p>';
      } else {
        var JN = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
        var dayTot = {};
        rows.forEach(function (r) { dayTot[r.date] = (dayTot[r.date] || 0) + (Number(r.nbLivraisons) || 0); });
        var dayList = Object.keys(dayTot).map(function (d) { return { date: d, n: dayTot[d] }; }).sort(function (a, b) { return b.n - a.n; });
        var wdAgg = {};
        dayList.forEach(function (d) { var k = new Date(d.date + "T12:00:00").getDay(); if (!wdAgg[k]) wdAgg[k] = { sum: 0, nb: 0 }; wdAgg[k].sum += d.n; wdAgg[k].nb++; });
        var wdL = [1, 2, 3, 4, 5, 6, 0].filter(function (k) { return wdAgg[k]; }).map(function (k) { return { label: JN[k], avg: wdAgg[k].sum / wdAgg[k].nb }; });
        var entDiff = {};
        rows.forEach(function (r) {
          var k = entrepotKey(r);
          if (!entDiff[k]) entDiff[k] = { label: entrepotLabel(r), liv: 0, ret: 0, inc: 0 };
          entDiff[k].liv += Number(r.nbLivraisons) || 0; entDiff[k].ret += sumRetard([r]); entDiff[k].inc += Number(r.incidents) || 0;
        });
        var entD = Object.keys(entDiff).map(function (k) { var e = entDiff[k]; e.taux = e.liv ? e.ret / e.liv * 100 : 0; return e; }).sort(function (a, b) { return (b.taux - a.taux) || (b.inc - a.inc) || (b.liv - a.liv); });
        body += '<div class="pr-sub">Jours les plus chargés</div>' +
          LM.prBars(dayList.slice(0, 5).map(function (d) { return { label: JN[new Date(d.date + "T12:00:00").getDay()].slice(0, 3) + " " + DB.fmtDate(d.date), value: d.n, text: DB.fmtNum(d.n) }; })) +
          '<div class="pr-sub">Charge moyenne par jour de la semaine</div>' +
          LM.prBars(wdL.map(function (x) { return { label: x.label, value: x.avg, text: DB.fmtNum(Math.round(x.avg)) }; })) +
          '<div class="pr-sub">Entrepôts en difficulté (retards signalés ÷ livraisons)</div>' +
          '<table class="pr-table"><thead><tr><th>#</th><th>Entrepôt</th><th class="num">Livraisons</th><th class="num">Retards</th><th class="num">Taux de retard</th><th class="num">Incidents</th></tr></thead><tbody>' +
            entD.map(function (e, i) { return '<tr><td>' + (i + 1) + '</td><td>' + LM.escapeHtml(e.label) + '</td><td class="num">' + DB.fmtNum(e.liv) + '</td><td class="num">' + DB.fmtNum(e.ret) + '</td><td class="num"><span class="pr-badge ' + (e.taux >= 5 ? "pr-badge-danger" : (e.taux >= 2 ? "pr-badge-warning" : "pr-badge-success")) + '">' + fmtPct(e.taux) + '</span></td><td class="num">' + DB.fmtNum(e.inc) + '</td></tr>'; }).join("") +
          '</tbody></table>';
      }
    }

    if (f.sections.bacs) {
      var BA = bacsAnalysis(rows);
      body += '<div class="pr-section-title">Bacs livrés</div>';
      if (!BA.nbLivJours) body += '<p class="pr-empty">Aucun bac saisi sur cette période.</p>';
      else {
        body += '<p class="pr-desc" style="margin-bottom:8px;">Moyennes et records calculés par livreur et par jour (tous entrepôts additionnés).</p>' +
          '<div class="pr-kpis">' + kp("Moyenne de bacs par jour", fmt1(BA.moyJour), '<div class="pr-kpi-sub">équipe entière · ' + BA.nbJours + ' jour(s)</div>') +
            kp("Moyenne par livreur et par jour", fmt1(BA.moyLivJour), '<div class="pr-kpi-sub">' + (BA.parLivraison != null ? fmt1(BA.parLivraison) + " bac(s) par livraison" : "—") + '</div>') +
            kp("Plus haut total", DB.fmtNum(BA.max.bacs), '<div class="pr-kpi-sub">' + LM.escapeHtml(BA.max.label) + ' · ' + DB.fmtDate(BA.max.date) + '</div>') +
            kp("Plus bas total", DB.fmtNum(BA.min.bacs), '<div class="pr-kpi-sub">' + LM.escapeHtml(BA.min.label) + ' · ' + DB.fmtDate(BA.min.date) + '</div>') + '</div>' +
          '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Moyenne de bacs par livreur et par jour</div>' +
            LM.prBars(BA.livs.slice(0, 10).map(function (o) { return { label: o.label, value: o.avg, text: fmt1(o.avg) }; })) + '</div>' +
          '<div class="pr-avoid"><div class="pr-sub">Bacs moyens par jour de la semaine</div>' +
            LM.prBars(BA.wd.labels.map(function (l, i) { return { label: l, value: BA.wd.values[i], text: fmt1(BA.wd.values[i]) }; })) + '</div></div>' +
          '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Les plus hauts totaux (livreur / jour)</div>' + recTable(BA.top, "bacs") + '</div>' +
          '<div class="pr-avoid"><div class="pr-sub">Les plus bas totaux (livreur / jour)</div>' + recTable(BA.bottom, "bacs") + '</div></div>';
      }
    }

    if (f.sections.pires) {
      var WA = worstDaysAnalysis(rows);
      body += '<div class="pr-section-title">Pires jours de la période</div>';
      if (!WA.nbJours) body += '<p class="pr-empty">Aucune livraison sur cette période.</p>';
      else {
        body += '<p class="pr-desc" style="margin-bottom:8px;">Les 5 jours les plus faibles selon chaque critère, comparés à la moyenne de la période (' + WA.nbJours + ' jour(s) avec livraisons).</p>' +
          '<div class="pr-two">' + worstDayLists(WA).map(function (L) {
            return '<div class="pr-avoid"><div class="pr-sub">' + L.title + '</div>' + (L.list.length ?
              '<table class="pr-table"><thead><tr><th>#</th><th>Jour</th><th class="num">Valeur</th><th>Détail</th></tr></thead><tbody>' +
                L.list.map(function (d, i) { return '<tr><td>' + (i + 1) + '</td><td>' + dayShort(d.date) + '</td><td class="num" style="white-space:nowrap;">' + L.val(d) + '</td><td><span class="pr-desc">' + LM.escapeHtml(L.sub(d)) + '</span></td></tr>'; }).join("") +
              '</tbody></table>' : '<p class="pr-desc">' + L.empty + '</p>') + '</div>';
          }).join("") + '</div>' +
          (WA.weekdays.length ? '<p class="pr-desc">Jours de la semaine les plus souvent concernés : ' + WA.weekdays.map(function (x) { return x.label + " (" + x.n + ")"; }).join(", ") + '.</p>' : '');
      }
    }

    if (f.sections.distances) {
      var DA = distanceAnalysis(rows);
      body += '<div class="pr-section-title">Distances parcourues</div>';
      if (!DA.nbLivJours) body += '<p class="pr-empty">Aucun kilométrage saisi sur cette période.</p>';
      else {
        var effTbl = function (list, first) {
          return '<table class="pr-table"><thead><tr><th>' + first + '</th><th class="num">Km</th><th class="num">Jours</th><th class="num">Km / jour</th><th class="num">Km / livr.</th><th class="num">Km / bac</th></tr></thead><tbody>' +
            list.map(function (g) { return '<tr><td>' + LM.escapeHtml(g.label) + '</td><td class="num">' + DB.fmtNum(Math.round(g.km)) + '</td><td class="num">' + g.nbJ + '</td><td class="num">' + fmt1(g.kmJour) + '</td><td class="num">' + (g.kmLiv != null ? fmt1(g.kmLiv) : "—") + '</td><td class="num">' + (g.kmBac != null ? fmt1(g.kmBac) : "—") + '</td></tr>'; }).join("") + '</tbody></table>';
        };
        body += '<p class="pr-desc" style="margin-bottom:8px;">Basé sur les kilomètres saisis au journal des livraisons.</p>' +
          '<div class="pr-kpis">' + kp("Km moyens par jour", fmt1(DA.moyJour), '<div class="pr-kpi-sub">équipe · ' + DB.fmtNum(Math.round(DA.total)) + ' km au total</div>') +
            kp("Km par livreur et par jour", fmt1(DA.moyLivJour), '<div class="pr-kpi-sub">' + DA.nbLivJours + ' journée(s) de livreur</div>') +
            kp("Km par livraison", DA.parLiv != null ? fmt1(DA.parLiv) : "—") + kp("Km par bac", DA.parBac != null ? fmt1(DA.parBac) : "—") + '</div>' +
          '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Km par entrepôt</div>' +
            LM.prBars(DA.ents.map(function (g) { return { label: g.label, value: g.km, text: DB.fmtNum(Math.round(g.km)) }; })) + '</div>' +
          '<div class="pr-avoid"><div class="pr-sub">Km moyens par jour de la semaine</div>' +
            LM.prBars(DA.wd.labels.map(function (l, i) { return { label: l, value: DA.wd.values[i], text: fmt1(DA.wd.values[i]) }; })) + '</div></div>' +
          '<div class="pr-avoid"><div class="pr-sub">Répartition des journées de livreur par distance</div>' +
            LM.prBars(DA.bins.labels.map(function (l, i) { return { label: l, value: DA.bins.counts[i], text: DA.bins.counts[i] }; })) + '</div>' +
          '<div class="pr-sub">Efficacité des tournées par livreur</div>' + effTbl(DA.livs.slice(0, 15), "Livreur") +
          '<div class="pr-avoid"><div class="pr-sub">Efficacité des tournées par entrepôt</div>' + effTbl(DA.ents, "Entrepôt") + '</div>' +
          '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Les plus longues journées (livreur / jour)</div>' + recTable(DA.top, "km") + '</div>' +
          '<div class="pr-avoid"><div class="pr-sub">Les plus courtes journées (livreur / jour)</div>' + recTable(DA.bottom, "km") + '</div></div>';
      }
    }

    if (f.sections.retards) {
      var A = retardAnalysis(rows);
      body += '<div class="pr-section-title">Analyse des retards</div>';
      if (!A.details.length) {
        body += '<p class="pr-empty">Aucun client en retard saisi sur cette période (voir la page Retards).</p>';
      } else {
        body += '<div class="pr-kpis">' +
          kp("Retard moyen", A.avg != null ? A.avg + " min" : "—") + kp("Retard maximum", A.max != null ? A.max + " min" : "—") +
          kp("Clients touchés", DB.fmtNum(A.nbClients)) + kp("Clients en retard 2 fois ou plus", DB.fmtNum(A.nbRecid)) + '</div>' +
          '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Temps de retard (clients par tranche)</div>' +
            LM.prBars(A.trLabels.map(function (l, i) { return { label: l, value: A.trCounts[i], text: A.trCounts[i], color: COL.late }; })) + '</div>' +
          '<div class="pr-avoid"><div class="pr-sub">Retards selon la distance du client</div>' +
            LM.prBars(A.distLabels.map(function (l, i) { return { label: l, value: A.distCounts[i], text: A.distCounts[i], color: COL.late }; })) + '</div></div>' +
          '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Taux de retard par jour de la semaine</div>' +
            LM.prBars(A.wdLabels.map(function (l, i) { return { label: l, value: A.wdValues[i], text: fmtPct(A.wdValues[i]), color: COL.late }; })) + '</div>' +
          '<div class="pr-avoid"><div class="pr-sub">Motifs de retard les plus fréquents</div>' +
            (A.motifs.length ? LM.prBars(A.motifs.slice(0, 8).map(function (m) { return { label: m.label, value: m.n, text: m.n }; })) : '<p class="pr-desc">Aucun justificatif renseigné.</p>') + '</div></div>' +
          (A.badgeKnown ? '<div class="pr-avoid"><div class="pr-sub">Temporalité pour badger (clients en retard)</div>' +
            LM.prBars(A.badge.map(function (b) { return { label: b.label, value: b.n, text: b.n + " (" + Math.round(b.n / A.details.length * 100) + " %)" + (b.avg != null ? " · " + b.avg + " min" : ""), color: COL.late }; })) + '</div>' : '');
      }
    }

    if (f.sections.controle) {
      var cres = computeControle(f.start, f.end);
      var ign = DB.getControleIgnores();
      var cActive = cres.notifs.filter(function (n) { return !ign[n.key]; });
      var cPct = cres.prevues ? Math.round(cres.couvertes / cres.prevues * 100) : 100;
      body += '<div class="pr-section-title">Contrôle des imports</div>' +
        '<p class="pr-desc" style="margin-bottom:8px;">Compare le journal au Planning (jours « Travail ») sur toute la période, hier au plus tard, tous entrepôts et livreurs confondus. Couverture des imports : <strong>' + cPct + ' %</strong> (' + cres.couvertes + ' / ' + cres.prevues + ' journées prévues) — ' + cActive.length + ' alerte(s) à vérifier.</p>' +
        (cActive.length ?
          '<table class="pr-table"><thead><tr><th>Type</th><th>Alerte</th><th>Détail</th></tr></thead><tbody>' +
            cActive.slice(0, 120).map(function (n) { var t = ctrlNotifText(n); return '<tr><td>' + LM.escapeHtml(CTRL_KINDS[n.kind].label) + '</td><td>' + LM.escapeHtml(t.title) + '</td><td>' + LM.escapeHtml(t.sub) + '</td></tr>'; }).join("") +
          '</tbody></table>' + (cActive.length > 120 ? '<p class="pr-desc">120 premières alertes affichées sur ' + cActive.length + '.</p>' : '') :
          '<p class="pr-empty">Tout est à jour : aucune alerte sur cette période.</p>');
    }

    if (f.sections.detail) {
      var sorted = rows.slice().sort(function (a, b) { return a.date.localeCompare(b.date); });
      body += '<div class="pr-section-title">Détail des entrées du journal (' + sorted.length + ')</div>' +
        (sorted.length > 500 ? '<p class="pr-desc" style="margin-bottom:8px;">Période étendue : ' + sorted.length + ' entrées listées ci-dessous.</p>' : "") +
        (sorted.length ?
          '<table class="pr-table"><thead><tr><th>Date</th><th>Entrepôt</th><th>Livreur</th><th class="num">Livr.</th><th class="num">Bacs</th><th class="num">Km</th><th class="num">Avance</th><th class="num">À l\'heure</th><th class="num">Retards</th><th class="num">Incid.</th><th>Source</th><th>Précisions</th></tr></thead><tbody>' +
            sorted.map(function (r) {
              var n = sumRetard([r]);
              var badge = SOURCE_BADGES[r.source] || SOURCE_BADGES.manuel;
              var badgeCls = { manuel: "pr-badge-info", import: "pr-badge-success", demo: "pr-badge-neutral" };
              var extra = [r.client, [r.adresse, r.codePostal, r.ville].filter(Boolean).join(" "), r.tournee ? "Tournée " + r.tournee : "", r.sequence ? "Séq. " + r.sequence : "", r.commentaire].filter(Boolean).join(" · ");
              return '<tr>' +
                '<td>' + DB.fmtDate(r.date) + '</td>' +
                '<td>' + LM.escapeHtml(entrepotLabel(r)) + '</td>' +
                '<td>' + LM.escapeHtml(livreurLabel(r)) + '</td>' +
                '<td class="num">' + DB.fmtNum(r.nbLivraisons) + '</td>' +
                '<td class="num">' + DB.fmtNum(r.nbBacs) + '</td>' +
                '<td class="num">' + DB.fmtNum(r.km) + '</td>' +
                '<td class="num">' + (r.nbEnAvance != null ? DB.fmtNum(r.nbEnAvance) : '<span class="pr-desc">—</span>') + '</td>' +
                '<td class="num">' + (r.nbALHeure != null ? DB.fmtNum(r.nbALHeure) : '<span class="pr-desc">—</span>') + '</td>' +
                '<td class="num">' + (n > 0 ? '<span class="pr-badge pr-badge-warning">' + n + '</span>' : '<span class="pr-desc">—</span>') + '</td>' +
                '<td class="num">' + (Number(r.incidents) ? DB.fmtNum(r.incidents) : '<span class="pr-desc">—</span>') + '</td>' +
                '<td><span class="pr-badge ' + (badgeCls[r.source] || "pr-badge-info") + '">' + badge.label + '</span></td>' +
                '<td>' + (extra ? '<span class="pr-desc">' + LM.escapeHtml(extra) + '</span>' : '') + '</td>' +
              '</tr>';
            }).join("") +
          '</tbody></table>' : '<p class="pr-empty">Aucune entrée ne correspond aux filtres sélectionnés.</p>');
    }

    LM.printReport("Statistiques de livraison", body, { subtitle: subtitle });
  }

  // ------------------------------------------------------------------
  // Journal : onglets
  // ------------------------------------------------------------------
  function renderJournalTab() {
    var panel = document.getElementById("journalPanel");
    if (journalTab === "import") renderImportTab(panel);
    else renderHistoriqueTab(panel);
  }

  // ---------------- Import Excel ----------------
  function renderImportTab(panel) {
    var lastBatch = lastImportBatchId ? DB.list("importBatches").filter(function (b) { return b.id === lastImportBatchId; })[0] : null;
    panel.innerHTML =
      '<div style="margin-top:14px;">' +
      (lastBatch ? '<div class="import-done"><div><strong>Import terminé :</strong> ' + DB.fmtNum(lastBatch.nbLignes) + ' ligne(s) depuis « ' + LM.escapeHtml(lastBatch.fichier) + ' ».<div class="text-sm text-faint">Une erreur ? Vous pouvez l\'annuler en un clic.</div></div>' +
        '<div class="flex gap-8"><button class="btn btn-danger btn-sm" id="btnUndoLast">Annuler cet import</button><button class="btn btn-secondary btn-sm" id="btnDismissLast">Fermer</button></div></div>' : '') +
      '<div class="dropzone" id="dropzone">' + LM.icon("file") +
        '<div><strong>Cliquez ou déposez un fichier Excel (.xlsx)</strong></div>' +
        '<div class="text-sm">La première ligne du fichier doit contenir les en-têtes de colonnes.</div>' +
      '</div>' +
      '<input type="file" id="fileInput" accept=".xlsx" style="display:none" />' +
      '<p class="text-sm icon-inline" style="margin-top:10px;"><a href="#" id="dlModele">' + LM.icon("download") + ' Télécharger un modèle de fichier Excel</a></p>' +
      '<div id="importPreview"></div>' +
      '</div>';

    document.getElementById("dlModele").addEventListener("click", function (e) {
      e.preventDefault();
      var ent = DB.list("entrepots")[0], liv = DB.list("livreurs")[0];
      var hier = DB.isoAddDays(DB.todayISO(), -1);
      XLSXLite.downloadWorkbook("modele_import_livraisons.xlsx", [{
        name: "Livraisons",
        rows: [
          ["Date", "Entrepôt", "Livreur", "Tournée", "Séquence", "Client", "N°", "Rue", "Code postal", "Ville", "Bacs", "Km", "Incidents", "Commentaire"],
          [hier, ent ? ent.nom : "Entrepôt Paris Nord", liv ? DB.livreurNomComplet(liv) : "Jean Dupont", "T1", "1", "Boulangerie Soleil", "12", "rue des Lilas", "75010", "Paris", 4, 3.2, 0, "Exemple (à supprimer)"]
        ],
        widths: [12, 24, 22, 10, 10, 26, 8, 26, 12, 16, 8, 8, 10, 28]
      }]);
    });
    var undoBtn = document.getElementById("btnUndoLast");
    if (undoBtn) undoBtn.addEventListener("click", function () {
      var nb = lastBatch ? lastBatch.nbLignes : 0;
      undoImportBatch(lastBatch.id);
      LM.toast("Import annulé : " + nb + " ligne(s) supprimée(s).", "success");
      render(document.getElementById("content"));
    });
    var dismissBtn = document.getElementById("btnDismissLast");
    if (dismissBtn) dismissBtn.addEventListener("click", function () { lastImportBatchId = null; renderImportTab(panel); });
    var dropzone = document.getElementById("dropzone");
    var fileInput = document.getElementById("fileInput");
    dropzone.addEventListener("click", function () { fileInput.click(); });
    dropzone.addEventListener("dragover", function (e) { e.preventDefault(); dropzone.classList.add("dragover"); });
    dropzone.addEventListener("dragleave", function () { dropzone.classList.remove("dragover"); });
    dropzone.addEventListener("drop", function (e) {
      e.preventDefault(); dropzone.classList.remove("dragover");
      if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
    });
    fileInput.addEventListener("change", function (e) { if (e.target.files[0]) handleFile(e.target.files[0]); });

    function handleFile(file) {
      if (!/\.xlsx$/i.test(file.name)) { LM.toast("Merci de sélectionner un fichier .xlsx", "danger"); return; }
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var result = XLSXLite.parseWorkbook(reader.result);
          var rows = result.rows.filter(function (r) { return r && r.some(function (c) { return c !== null && c !== undefined && c !== ""; }); });
          if (rows.length < 2) { LM.toast("Le fichier ne contient pas de données exploitables.", "danger"); return; }
          var headers = rows[0].map(function (h) { return (h || "").toString(); });
          var dataRows = rows.slice(1);
          pendingImport = { fileName: file.name, headers: headers, rows: dataRows, mapping: guessMapping(headers) };
          renderMappingUI();
        } catch (err) {
          console.error(err);
          LM.toast("Impossible de lire ce fichier : " + err.message, "danger");
        }
      };
      reader.onerror = function () { LM.toast("Erreur de lecture du fichier.", "danger"); };
      reader.readAsArrayBuffer(file);
    }

    function guessMapping(headers) {
      var mapping = headers.map(function () { return "ignore"; });
      var used = {};
      headers.forEach(function (h, i) {
        var norm = DB.normalizeStr(h);
        Object.keys(FIELD_SYNONYMS).forEach(function (field) {
          if (used[field]) return;
          var synonyms = FIELD_SYNONYMS[field];
          if (synonyms.indexOf(norm) !== -1 || synonyms.some(function (s) { return norm.indexOf(s) !== -1; })) {
            mapping[i] = field;
            used[field] = true;
          }
        });
      });
      return mapping;
    }

    function renderMappingUI() {
      var preview = document.getElementById("importPreview");
      var fieldOptions = ["ignore", "date", "entrepot", "livreur", "nbBacs", "tournee", "sequence", "client", "numero", "rue", "codePostal", "ville", "incidents", "km", "commentaire"];

      preview.innerHTML =
        '<div class="divider"></div>' +
        '<h3>Correspondance des colonnes</h3>' +
        '<p class="text-sm">Fichier : <strong>' + LM.escapeHtml(pendingImport.fileName) + '</strong> — ' + pendingImport.rows.length + ' ligne(s) détectée(s). Associez chaque colonne à un champ.</p>' +
        '<div class="table-wrap"><table><thead><tr>' +
          pendingImport.headers.map(function (h) { return '<th>' + LM.escapeHtml(h || "(vide)") + '</th>'; }).join("") +
        '</tr><tr>' +
          pendingImport.headers.map(function (h, i) {
            return '<th><select data-map="' + i + '">' +
              fieldOptions.map(function (f) { return '<option value="' + f + '"' + (pendingImport.mapping[i] === f ? " selected" : "") + '>' + FIELD_LABELS[f] + '</option>'; }).join("") +
              '</select></th>';
          }).join("") +
        '</tr></thead><tbody>' +
          pendingImport.rows.slice(0, 5).map(function (row) {
            return '<tr>' + pendingImport.headers.map(function (_, i) { return '<td>' + LM.escapeHtml(row[i] !== undefined && row[i] !== null ? row[i] : "") + '</td>'; }).join("") + '</tr>';
          }).join("") +
        '</tbody></table></div>' +
        '<p class="hint">Aperçu limité aux 5 premières lignes. * champs obligatoires.</p>' +
        '<div class="flex gap-10" style="margin-top:14px;">' +
          '<button class="btn btn-primary" id="btnConfirmImport">' + LM.icon("check") + ' Importer ' + pendingImport.rows.length + ' ligne(s)</button>' +
          '<button class="btn btn-secondary" id="btnCancelImport">Annuler</button>' +
        '</div>';

      preview.querySelectorAll("[data-map]").forEach(function (sel) {
        sel.addEventListener("change", function () {
          pendingImport.mapping[Number(sel.getAttribute("data-map"))] = sel.value;
        });
      });
      document.getElementById("btnCancelImport").addEventListener("click", function () { pendingImport = null; preview.innerHTML = ""; fileInput.value = ""; });
      document.getElementById("btnConfirmImport").addEventListener("click", confirmImport);
    }

    function confirmImport() {
      var mapping = pendingImport.mapping;
      var idxOf = {};
      mapping.forEach(function (f, i) { if (f !== "ignore") idxOf[f] = i; });
      if (idxOf.date === undefined || idxOf.entrepot === undefined) {
        LM.toast("Les champs Date et Entrepôt sont obligatoires.", "danger");
        return;
      }
      var batchId = DB.uid("imp");
      var unmatchedEnt = {}, unmatchedLiv = {};
      var newRecords = [];
      var flagsArr = [];        // pour chaque enregistrement : [{ code, line }]
      var issueStats = {};      // code -> { n, lines: [] }
      var todayIso = DB.todayISO();
      var twoYearsAgo = DB.isoAddDays(todayIso, -730);
      function flag(list, code, line) {
        list.push(code);
        var st = issueStats[code] = issueStats[code] || { n: 0, lines: [] };
        st.n++; if (st.lines.length < 4) st.lines.push(line);
      }

      pendingImport.rows.forEach(function (row, rowIdx) {
        var line = rowIdx + 2; // la ligne 1 du fichier contient les en-têtes
        var flags = [];
        var dateRaw = row[idxOf.date];
        var iso = parseDateCell(dateRaw);
        if (!iso) { flag([], "date_invalide", line); return; } // ligne sans date exploitable, ignorée

        var entNomRaw = idxOf.entrepot !== undefined ? (row[idxOf.entrepot] || "").toString().trim() : "";
        var entMatch = DB.resolveEntrepotByName(entNomRaw);
        if (entNomRaw && !entMatch) unmatchedEnt[entNomRaw] = true;

        var livNomRaw = idxOf.livreur !== undefined ? (row[idxOf.livreur] || "").toString().trim() : "";
        var livMatch = livNomRaw ? DB.resolveLivreurByName(livNomRaw) : null;
        if (livNomRaw && !livMatch) unmatchedLiv[livNomRaw] = true;

        // Contrôles de cohérence de la ligne
        if (!entNomRaw) flag(flags, "entrepot_vide", line);
        else if (!entMatch) flag(flags, "entrepot_inconnu", line);
        if (livNomRaw && !livMatch) flag(flags, "livreur_inconnu", line);
        if (livMatch && !DB.livreurEmbaucheLe(livMatch, iso)) flag(flags, "livreur_non_embauche", line);
        if (iso > todayIso) flag(flags, "date_future", line);
        else if (iso < twoYearsAgo) flag(flags, "date_ancienne", line);
        var bacsV = idxOf.nbBacs !== undefined ? Number(row[idxOf.nbBacs]) : 0;
        if (isFinite(bacsV) && (bacsV < 0 || bacsV > 1000)) flag(flags, "bacs_aberrant", line);
        var kmV = idxOf.km !== undefined ? Number(row[idxOf.km]) : 0;
        if (isFinite(kmV) && (kmV < 0 || kmV > 1500)) flag(flags, "km_aberrant", line);
        flagsArr.push(flags);

        // Chaque ligne du fichier = une commande = une livraison (nbLivraisons vaut toujours 1 ici).
        newRecords.push({
          date: iso,
          entrepotId: entMatch ? entMatch.id : null,
          entrepotNom: entNomRaw || null,
          livreurId: livMatch ? livMatch.id : null,
          livreurNom: livNomRaw || null,
          nbLivraisons: 1,
          nbBacs: idxOf.nbBacs !== undefined ? (Number(row[idxOf.nbBacs]) || 0) : 0,
          km: idxOf.km !== undefined ? (Number(row[idxOf.km]) || 0) : 0,
          incidents: idxOf.incidents !== undefined ? (Number(row[idxOf.incidents]) || 0) : 0,
          commentaire: idxOf.commentaire !== undefined ? (row[idxOf.commentaire] || "").toString() : "",
          tournee: idxOf.tournee !== undefined ? (row[idxOf.tournee] || "").toString().trim() : "",
          sequence: idxOf.sequence !== undefined ? (row[idxOf.sequence] || "").toString().trim() : "",
          client: idxOf.client !== undefined ? (row[idxOf.client] || "").toString().trim() : "",
          adresse: [
            idxOf.numero !== undefined ? (row[idxOf.numero] || "").toString().trim() : "",
            idxOf.rue !== undefined ? (row[idxOf.rue] || "").toString().trim() : ""
          ].filter(Boolean).join(" "),
          codePostal: idxOf.codePostal !== undefined ? (row[idxOf.codePostal] || "").toString().trim() : "",
          ville: idxOf.ville !== undefined ? (row[idxOf.ville] || "").toString().trim() : "",
          source: "import",
          importBatchId: batchId
        });
      });

      // Rapport de contrôle : problèmes bloquants / alertes avant d'enregistrer quoi que ce soit.
      var ISSUE_DEF = {
        date_invalide: { lvl: "erreur", label: "Date absente ou illisible — ligne ignorée" },
        entrepot_vide: { lvl: "alerte", label: "Entrepôt non renseigné" },
        date_future: { lvl: "alerte", label: "Date dans le futur" },
        date_ancienne: { lvl: "alerte", label: "Date antérieure à plus de 2 ans" },
        bacs_aberrant: { lvl: "alerte", label: "Nombre de bacs négatif ou supérieur à 1 000" },
        km_aberrant: { lvl: "alerte", label: "Kilométrage négatif ou supérieur à 1 500 km" },
        livreur_non_embauche: { lvl: "alerte", label: "Livreur pas encore embauché à cette date" },
        entrepot_inconnu: { lvl: "info", label: "Entrepôt non reconnu (conservé tel quel)" },
        livreur_inconnu: { lvl: "info", label: "Livreur non reconnu (conservé tel quel)" }
      };
      var issueCodes = Object.keys(issueStats);
      var blocking = issueCodes.filter(function (c) { return ISSUE_DEF[c].lvl !== "info"; });
      if (blocking.length) {
        var nbFlagged = flagsArr.filter(function (f) { return f.some(function (c) { return ISSUE_DEF[c].lvl !== "info"; }); }).length;
        var clean = newRecords.filter(function (r, i) { return !flagsArr[i].some(function (c) { return ISSUE_DEF[c].lvl !== "info"; }); });
        var order = ["erreur", "alerte", "info"];
        var rowsHtml = issueCodes.sort(function (a, b) { return order.indexOf(ISSUE_DEF[a].lvl) - order.indexOf(ISSUE_DEF[b].lvl); }).map(function (c) {
          var d = ISSUE_DEF[c], st = issueStats[c];
          var cls = d.lvl === "erreur" ? "badge-danger" : (d.lvl === "alerte" ? "badge-warning" : "badge-muted");
          return '<tr><td><span class="badge ' + cls + '">' + (d.lvl === "erreur" ? "Erreur" : (d.lvl === "alerte" ? "Alerte" : "Info")) + '</span></td><td class="text-sm">' + d.label + '</td><td class="num">' + st.n + '</td><td class="text-sm text-faint">ligne' + (st.lines.length > 1 ? "s" : "") + ' ' + st.lines.join(", ") + (st.n > st.lines.length ? "…" : "") + '</td></tr>';
        }).join("");
        LM.openModal({
          title: "Rapport de contrôle de l'import",
          wide: true,
          bodyHtml:
            '<p style="margin-top:0;"><strong>' + newRecords.length + ' ligne(s) exploitable(s)</strong> sur ' + pendingImport.rows.length + ' — dont <strong>' + nbFlagged + '</strong> avec une alerte' +
            (issueStats.date_invalide ? ', et <strong>' + issueStats.date_invalide.n + '</strong> ignorée(s) faute de date lisible' : '') + '.</p>' +
            '<div class="table-wrap"><table><thead><tr><th>Niveau</th><th>Problème</th><th class="num">Lignes</th><th>Où (n° de ligne du fichier)</th></tr></thead><tbody>' + rowsHtml + '</tbody></table></div>' +
            '<p class="hint">Les numéros de ligne correspondent au fichier Excel (la ligne 1 contient les en-têtes). Corrigez le fichier puis réimportez-le, ou choisissez ci-dessous.</p>',
          footerHtml:
            '<button class="btn btn-secondary" id="ctlCancel">Annuler l\'import</button>' +
            '<button class="btn btn-secondary" id="ctlAll">Importer tout (' + newRecords.length + ')</button>' +
            '<button class="btn btn-primary" id="ctlClean"' + (clean.length ? '' : ' disabled') + '>Importer sans les lignes à alerte (' + clean.length + ')</button>',
          onMount: function (m) {
            m.querySelector("#ctlCancel").addEventListener("click", LM.closeModal);
            m.querySelector("#ctlAll").addEventListener("click", function () { LM.closeModal(); continueImport(); });
            m.querySelector("#ctlClean").addEventListener("click", function () { LM.closeModal(); newRecords = clean; continueImport(); });
          }
        });
        return;
      }
      continueImport();
      return;

      function continueImport() {
      // Doublons avec le journal existant ?
      var existingSig = {};
      DB.list("livraisons").forEach(function (r) { if (recordHasIdentity(r)) existingSig[recordSignature(r)] = true; });
      var dupes = newRecords.filter(function (r) { return recordHasIdentity(r) && existingSig[recordSignature(r)]; });
      var sameFile = DB.list("importBatches").some(function (b) { return b.fichier === pendingImport.fileName; });

      function commit(records, nbSkipped) {
        DB.bulkAdd("livraisons", records);
        var inserted = records.length;
        DB.add("importBatches", { id: batchId, fichier: pendingImport.fileName, date: new Date().toISOString(), nbLignes: inserted });
        DB.logHistorique("Analyse", "ajout", "Import de " + inserted + " livraison(s) depuis " + pendingImport.fileName + (nbSkipped ? " (" + nbSkipped + " doublon(s) ignoré(s))" : ""));

        var msg = inserted + " commande(s)/livraison(s) importée(s)." + (nbSkipped ? " " + nbSkipped + " doublon(s) ignoré(s)." : "");
        var unmEnt = Object.keys(unmatchedEnt), unmLiv = Object.keys(unmatchedLiv);
        if (unmEnt.length) msg += " " + unmEnt.length + " entrepôt(s) non reconnu(s) (conservés tels quels).";
        if (unmLiv.length) msg += " " + unmLiv.length + " livreur(s) non reconnu(s) (conservés tels quels).";
        LM.toast(msg, "success");

        lastImportBatchId = inserted ? batchId : null;
        pendingImport = null;
        render(document.getElementById("content"));
      }

      if (!dupes.length) { commit(newRecords, 0); return; }

      var dupSet = {};
      dupes.forEach(function (r) { dupSet[recordSignature(r)] = true; });
      var fresh = newRecords.filter(function (r) { return !(recordHasIdentity(r) && existingSig[recordSignature(r)]); });
      LM.openModal({
        title: "Doublons détectés",
        bodyHtml:
          '<p><strong>' + dupes.length + ' ligne(s) sur ' + newRecords.length + '</strong> existent déjà dans le journal (même date, entrepôt, livreur, client, adresse et séquence).' +
          (sameFile ? ' Un fichier nommé « ' + LM.escapeHtml(pendingImport.fileName) + ' » a déjà été importé.' : '') + '</p>' +
          '<div class="table-wrap"><table><thead><tr><th>Date</th><th>Entrepôt</th><th>Client</th><th>Adresse</th></tr></thead><tbody>' +
          dupes.slice(0, 5).map(function (r) {
            return '<tr><td class="text-sm">' + DB.fmtDate(r.date) + '</td><td class="text-sm">' + LM.escapeHtml(r.entrepotNom || "—") + '</td><td class="text-sm">' + LM.escapeHtml(r.client || "—") + '</td><td class="text-sm">' + LM.escapeHtml(r.adresse || "—") + '</td></tr>';
          }).join("") + '</tbody></table></div>' +
          (dupes.length > 5 ? '<p class="text-sm text-faint">… et ' + (dupes.length - 5) + ' autre(s).</p>' : ''),
        footerHtml:
          '<button class="btn btn-secondary" id="dupCancel">Annuler l\'import</button>' +
          '<button class="btn btn-secondary" id="dupAll">Tout importer quand même</button>' +
          '<button class="btn btn-primary" id="dupSkip"' + (fresh.length ? '' : ' disabled') + '>Importer sans les doublons (' + fresh.length + ')</button>',
        onMount: function (m) {
          m.querySelector("#dupCancel").addEventListener("click", function () { LM.closeModal(); });
          m.querySelector("#dupAll").addEventListener("click", function () { LM.closeModal(); commit(newRecords, 0); });
          m.querySelector("#dupSkip").addEventListener("click", function () { LM.closeModal(); commit(fresh, dupes.length); });
        }
      });
      } // fin de continueImport
    }
  }

  function parseDateCell(v) {
    if (v === null || v === undefined || v === "") return null;
    if (typeof v === "number") {
      try { return XLSXLite.excelSerialToDate(v).toISOString().slice(0, 10); } catch (e) { return null; }
    }
    var s = v.toString().trim();
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) return m[1] + "-" + pad2(m[2]) + "-" + pad2(m[3]);
    m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/.exec(s);
    if (m) return m[3] + "-" + pad2(m[2]) + "-" + pad2(m[1]);
    var d = new Date(s);
    if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
    return null;
  }
  function pad2(n) { n = String(n); return n.length < 2 ? "0" + n : n; }

  // ---------------- Saisie manuelle (pop-up) ----------------
  // Principe : un pop-up avec un onglet par date. Dans chaque onglet, à gauche on cherche un livreur
  // (il vient alors dans le cadre « Livreurs » de la date) ; en cliquant sur un livreur de ce cadre,
  // la partie droite permet de chercher un entrepôt, qui vient dans le cadre « Entrepôts » avec ses
  // quatre champs : commandes, bacs, retards, distance. Le bouton « Importer » enregistre tout d'un
  // coup dans le journal. Le brouillon (variable `saisie`) survit à la fermeture du pop-up : rien
  // n'est perdu si l'on referme par erreur. Le champ « Retards » crée, comme avant, le signalement
  // correspondant dans la page Retards (DB.upsertRetard).
  var saisie = { days: [], activeDate: null, activeLiv: {}, mode: "date", pickedLiv: [], tabLiv: null };
  var saisieIdx = null; // cache : date -> { "livreurId|entrepotId": nb de commandes déjà au journal }

  function smNorm(s) {
    if (!s) return "";
    return s.toString().trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ");
  }

  function saisieReset() { saisie.days = []; saisie.activeDate = null; saisie.activeLiv = {}; saisie.pickedLiv = []; saisie.tabLiv = null; }

  function saisieFindDay(iso) {
    for (var i = 0; i < saisie.days.length; i++) { if (saisie.days[i].date === iso) return saisie.days[i]; }
    return null;
  }

  function saisieAddDate(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
    var existing = saisieFindDay(iso);
    saisie.activeDate = iso;
    if (existing) return false;
    saisie.days.push({ date: iso, livreurs: [] });
    saisie.days.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
    return true;
  }

  function saisieNewRow(entrepotId, auto) {
    return { uid: DB.uid("sme"), entrepotId: entrepotId, nbLivraisons: "", nbBacs: "", nbEnAvance: "", nbALHeure: "", retards: "", km: "", errField: null, auto: !!auto };
  }

  function saisieFindLiv(day, livId) {
    if (!day) return null;
    for (var i = 0; i < day.livreurs.length; i++) { if (day.livreurs[i].livreurId === livId) return day.livreurs[i]; }
    return null;
  }

  function saisieAddLivreur(day, livId) {
    var lv = saisieFindLiv(day, livId);
    if (!lv) { lv = { livreurId: livId, entrepots: [] }; day.livreurs.push(lv); }
    return lv;
  }

  function saisieRowHasData(r) {
    return r.nbLivraisons !== "" || r.nbBacs !== "" || r.nbEnAvance !== "" || r.nbALHeure !== "" || r.retards !== "" || r.km !== "";
  }

  function saisieNum(v) { return Number(v) || 0; }

  // Ligne ajoutée automatiquement (entrepôts habituels du livreur) et laissée vide : ignorée à l'import.
  function saisieRowSkippable(r) { return !!r.auto && !saisieRowHasData(r); }

  function saisieDayTotals(day) {
    var t = { liv: day.livreurs.length, ent: 0, cmd: 0, bacs: 0 };
    day.livreurs.forEach(function (lv) {
      lv.entrepots.forEach(function (r) { if (saisieRowSkippable(r)) return; t.ent++; t.cmd += saisieNum(r.nbLivraisons); t.bacs += saisieNum(r.nbBacs); });
    });
    return t;
  }

  function saisieTotals() {
    var t = { dates: 0, ent: 0, cmd: 0, bacs: 0 };
    saisie.days.forEach(function (d) {
      var x = saisieDayTotals(d);
      if (x.ent) t.dates++;
      t.ent += x.ent; t.cmd += x.cmd; t.bacs += x.bacs;
    });
    return t;
  }

  // Commandes déjà présentes au journal pour (date, livreur, entrepôt) : sert à avertir d'un doublon.
  function saisieJournalCount(date, livId, entId) {
    if (!saisieIdx) saisieIdx = {};
    var m = saisieIdx[date];
    if (!m) {
      m = saisieIdx[date] = {};
      DB.list("livraisons").forEach(function (r) {
        if (r.date !== date || !r.livreurId || !r.entrepotId) return;
        var k = r.livreurId + "|" + r.entrepotId;
        var n = (r.nbLivraisons !== undefined && r.nbLivraisons !== null) ? (Number(r.nbLivraisons) || 0) : 1;
        m[k] = (m[k] || 0) + n;
      });
    }
    return m[livId + "|" + entId] || 0;
  }

  // Avertissement affiché à côté d'un livreur pour la date de l'onglet (repos, absence, pas embauché).
  function saisieLivreurWarn(l, date) {
    if (!DB.livreurEmbaucheLe(l, date)) return "Pas encore embauché";
    var e = DB.planningEntreeFor(l.id, date);
    if (e && e.type !== "travail") return ctrlTypeLabel(e.type);
    return "";
  }

  function saisieDateLabel(iso) {
    return new Date(iso + "T00:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit" });
  }

  // Prépare le brouillon depuis le contrôle quotidien : une date + des livreurs (avec leur entrepôt).
  function saisiePrefill(dateIso, pairs) {
    var added = 0;
    saisie.mode = "date";
    saisieAddDate(dateIso);
    var day = saisieFindDay(dateIso);
    pairs.forEach(function (p) {
      var lv = saisieAddLivreur(day, p.livreurId);
      if (p.entrepotId && !lv.entrepots.some(function (r) { return r.entrepotId === p.entrepotId; })) {
        lv.entrepots.push(saisieNewRow(p.entrepotId));
        added++;
      }
      saisie.activeLiv[dateIso] = p.livreurId;
    });
    return added;
  }

  function openSaisieModal() {
    saisieIdx = {};
    if (!saisie.days.length) saisieAddDate(DB.todayISO());
    else if (!saisieFindDay(saisie.activeDate)) saisie.activeDate = saisie.days[0].date;

    var pendingRm = null; // clé d'une suppression en attente de confirmation (2e clic)
    var addOpen = false;
    var addLivOpen = false;
    var resetArmed = false;
    var modalEl = null;

    function q(sel) { return modalEl.querySelector(sel); }
    function activeDay() { return saisieFindDay(saisie.activeDate); }
    function activeLivEntry() {
      var day = activeDay();
      return day ? saisieFindLiv(day, saisie.activeLiv[day.date]) : null;
    }
    function disarm() { pendingRm = null; resetArmed = false; }

    LM.openModal({
      title: "Saisie manuelle des livraisons",
      bodyHtml:
        '<div class="sm-mode" id="smMode" style="display:flex;gap:6px;align-items:center;margin-bottom:12px;flex-wrap:wrap;"></div>' +
        '<div class="sm-tabs" id="smTabs"></div>' +
        '<div id="smAddPanel"></div>' +
        '<div id="smBody"></div>',
      footerHtml:
        '<span class="sm-summary" id="smSummary"></span>' +
        '<button type="button" class="btn btn-ghost" id="smReset">Tout effacer</button>' +
        '<button type="button" class="btn btn-secondary" id="smClose">Fermer</button>' +
        '<button type="button" class="btn btn-primary" id="smImport">' + LM.icon("check") + ' Importer</button>',
      onMount: function (modal) {
        modalEl = modal;
        modal.classList.add("modal-saisie");
        renderAll();
        q("#smClose").addEventListener("click", LM.closeModal);
        q("#smImport").addEventListener("click", tryImport);
        q("#smReset").addEventListener("click", function () {
          if (!resetArmed) { disarm(); resetArmed = true; renderSummary(); return; }
          saisieReset();
          saisieAddDate(DB.todayISO());
          disarm();
          renderAll();
        });
      }
    });

    // ------------------------------------------------------------------ rendu
    function renderAll() {
      if (isLivMode()) syncLivMode();
      renderMode();
      renderTabs();
      renderAddPanel();
      renderBody();
      renderSummary();
    }

    // ------------------------------------------------------------------ mode « par livreur »
    // Les deux modes travaillent sur le même brouillon (date -> livreur -> entrepôts) : seul l'axe de
    // navigation change. On peut donc basculer de l'un à l'autre sans rien perdre.
    function isLivMode() { return saisie.mode === "livreur"; }
    function livName(id) { var l = DB.get("livreurs", id); return l ? DB.livreurNomComplet(l) : "Livreur supprimé"; }

    function livTabs() {
      var seen = {}, out = [], extra = [];
      saisie.pickedLiv.forEach(function (id) { if (!seen[id]) { seen[id] = true; out.push(id); } });
      saisie.days.forEach(function (d) { d.livreurs.forEach(function (lv) { if (!seen[lv.livreurId]) { seen[lv.livreurId] = true; extra.push(lv.livreurId); } }); });
      extra.sort(function (a, b) { return livName(a).localeCompare(livName(b), "fr"); });
      return out.concat(extra);
    }

    function livDays(id) {
      return saisie.days.filter(function (d) { return !!saisieFindLiv(d, id); });
    }

    function livTotals(id) {
      var t = { ent: 0, cmd: 0, jours: 0 };
      livDays(id).forEach(function (d) {
        var lv = saisieFindLiv(d, id);
        t.jours++;
        lv.entrepots.forEach(function (r) { if (saisieRowSkippable(r)) return; t.ent++; t.cmd += saisieNum(r.nbLivraisons); });
      });
      return t;
    }

    // Garde le livreur et le jour actifs cohérents entre eux (le jour actif doit appartenir au livreur).
    function syncLivMode() {
      var tabs = livTabs();
      if (!tabs.length) { saisie.tabLiv = null; return; }
      if (tabs.indexOf(saisie.tabLiv) === -1) saisie.tabLiv = tabs[0];
      var days = livDays(saisie.tabLiv);
      var cur = saisieFindDay(saisie.activeDate);
      if (!cur || !saisieFindLiv(cur, saisie.tabLiv)) { if (days.length) saisie.activeDate = days[0].date; }
      var d = saisieFindDay(saisie.activeDate);
      if (d && saisieFindLiv(d, saisie.tabLiv)) saisie.activeLiv[d.date] = saisie.tabLiv;
    }

    // Rattache le livreur de l'onglet à une date (créée au besoin), avec en option ses entrepôts habituels.
    function attachLiv(iso, withEnts) {
      var day = saisieFindDay(iso);
      if (!day || !saisie.tabLiv) return;
      var existed = !!saisieFindLiv(day, saisie.tabLiv);
      var lv = saisieAddLivreur(day, saisie.tabLiv);
      saisie.activeLiv[iso] = saisie.tabLiv;
      if (withEnts && !existed && !lv.entrepots.length) {
        var l = DB.get("livreurs", saisie.tabLiv);
        DB.list("entrepots").forEach(function (e) { if (l && DB.livreurAEntrepot(l, e.id)) lv.entrepots.push(saisieNewRow(e.id, true)); });
      }
    }

    function renderMode() {
      var el = q("#smMode");
      var b = function (m, label) {
        return '<button type="button" class="btn btn-sm ' + (saisie.mode === m ? 'btn-primary' : 'btn-secondary') + '" data-smmode="' + m + '">' + label + '</button>';
      };
      el.innerHTML = '<span class="text-sm text-muted">Saisir :</span>' + b("date", "Par date") + b("livreur", "Par livreur") +
        '<span class="text-sm text-faint" style="margin-left:6px;">' + (isLivMode()
          ? 'Choisissez un livreur, puis ses jours et ses entrepôts.'
          : 'Choisissez une date, puis les livreurs et leurs entrepôts.') + '</span>';
      el.querySelectorAll("[data-smmode]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var m = btn.getAttribute("data-smmode");
          if (m === saisie.mode) return;
          saisie.mode = m;
          addOpen = false; addLivOpen = false; disarm();
          if (m === "date") {
            if (!saisie.days.length) saisieAddDate(DB.todayISO());
            else if (!saisieFindDay(saisie.activeDate)) saisie.activeDate = saisie.days[0].date;
          } else {
            var cur = saisieFindDay(saisie.activeDate);
            var curLiv = cur ? saisie.activeLiv[cur.date] : null;
            if (curLiv) saisie.tabLiv = curLiv;
          }
          renderAll();
        });
      });
    }

    function renderLeft() { if (isLivMode()) renderDayFrame(); else renderLivFrame(); }

    function renderSummary() {
      var t = saisieTotals();
      var el = q("#smSummary");
      el.innerHTML = t.ent
        ? '<strong>' + t.ent + '</strong> entrée' + (t.ent > 1 ? 's' : '') + ' sur <strong>' + t.dates + '</strong> date' + (t.dates > 1 ? 's' : '') + ' · <strong>' + t.cmd + '</strong> commande' + (t.cmd > 1 ? 's' : '') + ' · <strong>' + t.bacs + '</strong> bac' + (t.bacs > 1 ? 's' : '')
        : 'Aucune entrée saisie pour le moment';
      var btn = q("#smImport");
      btn.disabled = !t.ent;
      btn.innerHTML = LM.icon("check") + ' Importer' + (t.ent ? ' (' + t.ent + ')' : '');
      var rst = q("#smReset");
      rst.textContent = resetArmed ? "Confirmer l'effacement" : "Tout effacer";
      rst.className = "btn " + (resetArmed ? "btn-danger" : "btn-ghost");
      rst.style.display = (t.ent || saisie.days.length > 1) ? "" : "none";
    }

    function renderTabs() { if (isLivMode()) renderTabsLiv(); else renderTabsDate(); }

    function renderTabsLiv() {
      var el = q("#smTabs");
      var tabs = livTabs();
      el.innerHTML = tabs.map(function (id) {
        var t = livTotals(id);
        var active = id === saisie.tabLiv;
        var armed = pendingRm === "L:" + id;
        var rm = armed
          ? '<button type="button" class="sm-tab-x sm-tab-x-confirm" data-smrmliv="' + id + '">Retirer ?</button>'
          : '<button type="button" class="sm-tab-x" data-smrmliv="' + id + '" title="Retirer ce livreur">' + LM.icon("close") + '</button>';
        return '<div class="sm-tab' + (active ? ' active' : '') + '">' +
          '<button type="button" class="sm-tab-main" data-smtabliv="' + id + '">' + LM.escapeHtml(livName(id)) +
          (t.ent ? ' <span class="sm-tab-n">' + t.ent + '</span>' : '') + '</button>' + rm + '</div>';
      }).join("") +
        '<button type="button" class="btn btn-secondary btn-sm" id="smAddLiv">' + LM.icon("plus") + ' Ajouter un livreur</button>';

      el.querySelectorAll("[data-smtabliv]").forEach(function (b) {
        b.addEventListener("click", function () {
          saisie.tabLiv = b.getAttribute("data-smtabliv");
          addOpen = false; addLivOpen = false; disarm();
          renderAll();
        });
      });
      el.querySelectorAll("[data-smrmliv]").forEach(function (b) {
        b.addEventListener("click", function () {
          var id = b.getAttribute("data-smrmliv");
          var hasData = livDays(id).some(function (d) { return saisieFindLiv(d, id).entrepots.some(saisieRowHasData); });
          if (hasData && pendingRm !== "L:" + id) { disarm(); pendingRm = "L:" + id; renderTabs(); renderSummary(); return; }
          saisie.days.forEach(function (d) { d.livreurs = d.livreurs.filter(function (x) { return x.livreurId !== id; }); });
          saisie.days = saisie.days.filter(function (d) { return d.livreurs.length > 0; });
          saisie.pickedLiv = saisie.pickedLiv.filter(function (x) { return x !== id; });
          if (saisie.tabLiv === id) saisie.tabLiv = null;
          addOpen = false; addLivOpen = false; disarm();
          renderAll();
        });
      });
      q("#smAddLiv").addEventListener("click", function () {
        addLivOpen = !addLivOpen; addOpen = false;
        renderAddPanel();
      });
    }

    function renderTabsDate() {
      var el = q("#smTabs");
      el.innerHTML = saisie.days.map(function (d) {
        var t = saisieDayTotals(d);
        var active = d.date === saisie.activeDate;
        var armed = pendingRm === "d:" + d.date;
        var rm = armed
          ? '<button type="button" class="sm-tab-x sm-tab-x-confirm" data-smrm="' + d.date + '">Supprimer ?</button>'
          : '<button type="button" class="sm-tab-x" data-smrm="' + d.date + '" title="Retirer cette date">' + LM.icon("close") + '</button>';
        return '<div class="sm-tab' + (active ? ' active' : '') + '">' +
          '<button type="button" class="sm-tab-main" data-smdate="' + d.date + '">' + LM.escapeHtml(saisieDateLabel(d.date)) +
          (t.ent ? ' <span class="sm-tab-n">' + t.ent + '</span>' : '') + '</button>' + rm + '</div>';
      }).join("") +
        '<button type="button" class="btn btn-secondary btn-sm" id="smAddDate">' + LM.icon("plus") + ' Ajouter une date</button>';

      el.querySelectorAll("[data-smdate]").forEach(function (b) {
        b.addEventListener("click", function () {
          saisie.activeDate = b.getAttribute("data-smdate");
          disarm();
          renderAll();
        });
      });
      el.querySelectorAll("[data-smrm]").forEach(function (b) {
        b.addEventListener("click", function () {
          var iso = b.getAttribute("data-smrm");
          var d = saisieFindDay(iso);
          if (!d) return;
          var hasData = d.livreurs.length > 0;
          if (hasData && pendingRm !== "d:" + iso) { disarm(); pendingRm = "d:" + iso; renderTabs(); renderSummary(); return; }
          saisie.days = saisie.days.filter(function (x) { return x.date !== iso; });
          if (!saisie.days.length) saisieAddDate(DB.todayISO());
          else if (saisie.activeDate === iso) saisie.activeDate = saisie.days[0].date;
          disarm();
          renderAll();
        });
      });
      q("#smAddDate").addEventListener("click", function () {
        addOpen = !addOpen;
        renderAddPanel();
      });
    }

    function renderAddPanel() {
      var el = q("#smAddPanel");
      if (isLivMode() && addLivOpen) { renderAddLivPanel(el); return; }
      if (!addOpen || (isLivMode() && !saisie.tabLiv)) { el.innerHTML = ""; return; }
      var refDays = isLivMode() ? livDays(saisie.tabLiv) : saisie.days;
      var last = refDays.length ? refDays[refDays.length - 1].date : DB.todayISO();
      var suggestion = refDays.length ? ctrlAddDays(last, 1) : last;
      el.innerHTML =
        '<div class="date-picker-panel sm-addpanel"><div class="form-row" style="margin-bottom:0;align-items:flex-end;">' +
          '<div class="field mb-0" style="flex:0 0 160px;"><label class="text-sm text-muted" style="margin-bottom:4px;">Une date</label><input type="date" id="smDateOne" value="' + suggestion + '" /></div>' +
          '<div class="field mb-0"><button type="button" class="btn btn-secondary btn-sm" id="smDateOneBtn">' + LM.icon("plus") + ' Ajouter</button></div>' +
          '<div class="sm-sep"></div>' +
          '<div class="field mb-0" style="flex:0 0 140px;"><label class="text-sm text-muted" style="margin-bottom:4px;">Du</label><input type="date" id="smRangeStart" /></div>' +
          '<div class="field mb-0" style="flex:0 0 140px;"><label class="text-sm text-muted" style="margin-bottom:4px;">Au</label><input type="date" id="smRangeEnd" /></div>' +
          '<div class="field mb-0"><div class="checkbox-row" style="height:38px;"><input type="checkbox" id="smSkipSun" checked /><label for="smSkipSun">Sans les dimanches</label></div></div>' +
          '<div class="field mb-0"><button type="button" class="btn btn-secondary btn-sm" id="smRangeBtn">' + LM.icon("plus") + ' Ajouter la plage</button></div>' +
          (isLivMode() ? '<div class="field mb-0"><div class="checkbox-row" style="height:38px;"><input type="checkbox" id="smWithEnts" checked /><label for="smWithEnts">Ajouter ses entrepôts habituels</label></div></div>' : '') +
        '</div></div>';
      var withEnts = function () { var c = q("#smWithEnts"); return !!(c && c.checked); };
      q("#smDateOneBtn").addEventListener("click", function () {
        var v = q("#smDateOne").value;
        if (!v) { LM.toast("Choisissez une date.", "danger"); return; }
        saisieAddDate(v);
        if (isLivMode()) attachLiv(v, withEnts());
        addOpen = false; disarm();
        renderAll();
      });
      q("#smRangeBtn").addEventListener("click", function () {
        var s = q("#smRangeStart").value, e = q("#smRangeEnd").value;
        if (!s || !e || s > e) { LM.toast("Plage de dates invalide.", "danger"); return; }
        var skip = q("#smSkipSun").checked, first = null, n = 0, d = s;
        while (d <= e && n < 62) {
          var isSunday = new Date(d + "T00:00:00").getDay() === 0;
          if (!(skip && isSunday)) { saisieAddDate(d); if (isLivMode()) attachLiv(d, withEnts()); if (!first) first = d; n++; }
          d = ctrlAddDays(d, 1);
        }
        if (first) saisie.activeDate = first;
        if (d <= e) LM.toast("Plage limitée à 62 jours.", "danger");
        addOpen = false; disarm();
        renderAll();
      });
    }

    function renderAddLivPanel(el) {
      el.innerHTML =
        '<div class="date-picker-panel sm-addpanel"><div class="sm-search" style="max-width:380px;"><span class="sm-search-ic">' + LM.icon("search") + '</span>' +
        '<input type="text" class="sm-input" id="smTabLivSearch" placeholder="Rechercher un livreur à ajouter…" autocomplete="off" /><div class="sm-drop" id="smTabLivDrop" hidden></div></div></div>';
      bindSearch(q("#smTabLivSearch"), q("#smTabLivDrop"), function () {
        var taken = {};
        livTabs().forEach(function (id) { taken[id] = true; });
        return DB.list("livreurs").filter(function (l) { return !taken[l.id]; }).map(function (l) {
          var ents = (Array.isArray(l.entrepotIds) ? l.entrepotIds : []).map(function (id) { return DB.entrepotNom(id); }).filter(function (x) { return !!x; });
          return { id: l.id, label: DB.livreurNomComplet(l), sub: ents.join(", ") };
        }).sort(function (a, b) { return a.label.localeCompare(b.label, "fr"); });
      }, function (item) {
        if (saisie.pickedLiv.indexOf(item.id) === -1) saisie.pickedLiv.push(item.id);
        saisie.tabLiv = item.id;
        addLivOpen = false;
        addOpen = livDays(item.id).length === 0; // ouvre directement le choix des jours
        disarm();
        renderAll();
      });
      q("#smTabLivSearch").focus();
    }

    function renderBody() { if (isLivMode()) renderBodyLiv(); else renderBodyDate(); }

    function renderBodyLiv() {
      var body = q("#smBody");
      var id = saisie.tabLiv;
      if (!id) {
        body.innerHTML = '<div class="sm-empty" style="margin-top:6px;">Aucun livreur sélectionné.<br />Cliquez sur « Ajouter un livreur » pour commencer.</div>';
        return;
      }
      body.innerHTML =
        '<div class="sm-cols">' +
          '<div class="sm-col">' +
            '<label class="sm-label">Jours <span class="sm-label-sub">— ' + LM.escapeHtml(livName(id)) + '</span></label>' +
            '<div style="margin-bottom:8px;"><button type="button" class="btn btn-secondary btn-sm" id="smAddDays">' + LM.icon("plus") + ' Ajouter des jours</button></div>' +
            '<div class="sm-frame" id="smLivFrame"></div>' +
          '</div>' +
          '<div class="sm-col">' +
            '<label class="sm-label" id="smEntLabel">Entrepôts</label>' +
            '<div class="sm-search"><span class="sm-search-ic">' + LM.icon("search") + '</span><input type="text" class="sm-input" id="smEntSearch" placeholder="Rechercher un entrepôt…" autocomplete="off" /><div class="sm-drop" id="smEntDrop" hidden></div></div>' +
            '<div class="sm-frame" id="smEntFrame"></div>' +
          '</div>' +
        '</div>';
      q("#smAddDays").addEventListener("click", function () {
        addOpen = !addOpen; addLivOpen = false;
        renderAddPanel();
      });
      renderDayFrame();
      renderEntFrame();
      bindSearch(q("#smEntSearch"), q("#smEntDrop"), entItems, pickEntrepot);
    }

    // Cadre de gauche en mode « par livreur » : les jours saisis pour le livreur de l'onglet.
    function renderDayFrame() {
      var frame = q("#smLivFrame");
      var id = saisie.tabLiv;
      if (!frame || !id) return;
      var l = DB.get("livreurs", id);
      var days = livDays(id);
      if (!days.length) {
        frame.innerHTML = '<div class="sm-empty">Aucun jour pour ce livreur.<br />Cliquez sur « Ajouter des jours » ci-dessus.</div>';
        return;
      }
      frame.innerHTML = days.map(function (day) {
        var lv = saisieFindLiv(day, id);
        var cmd = 0;
        lv.entrepots.forEach(function (r) { cmd += saisieNum(r.nbLivraisons); });
        var meta = lv.entrepots.length
          ? lv.entrepots.length + ' entrepôt' + (lv.entrepots.length > 1 ? 's' : '') + ' · ' + cmd + ' commande' + (cmd > 1 ? 's' : '')
          : 'Aucun entrepôt';
        var warn = l ? saisieLivreurWarn(l, day.date) : "";
        var armed = pendingRm === "j:" + day.date;
        return '<div class="sm-liv' + (day.date === saisie.activeDate ? ' active' : '') + (lv.entrepots.length ? '' : ' sm-liv-empty') + '" data-smday="' + day.date + '" tabindex="0" role="button">' +
          '<div class="sm-liv-main"><span class="sm-liv-name">' + LM.escapeHtml(saisieDateLabel(day.date)) + '</span>' +
          '<span class="sm-liv-meta">' + meta + '</span>' +
          (warn ? '<span class="badge badge-warning sm-liv-warn">' + LM.escapeHtml(warn) + '</span>' : '') + '</div>' +
          (armed
            ? '<button type="button" class="sm-x sm-x-confirm" data-smdayrm="' + day.date + '">Retirer ?</button>'
            : '<button type="button" class="sm-x" data-smdayrm="' + day.date + '" title="Retirer ce jour">' + LM.icon("close") + '</button>') +
          '</div>';
      }).join("");

      frame.querySelectorAll("[data-smday]").forEach(function (card) {
        function select() {
          var iso = card.getAttribute("data-smday");
          saisie.activeDate = iso;
          saisie.activeLiv[iso] = id;
          disarm();
          renderDayFrame();
          renderEntFrame();
          renderSummary();
        }
        card.addEventListener("click", select);
        card.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(); } });
      });
      frame.querySelectorAll("[data-smdayrm]").forEach(function (b) {
        b.addEventListener("click", function (e) {
          e.stopPropagation();
          var iso = b.getAttribute("data-smdayrm");
          var day = saisieFindDay(iso);
          var lv = day ? saisieFindLiv(day, id) : null;
          if (!lv) return;
          var hasData = lv.entrepots.some(saisieRowHasData);
          if (hasData && pendingRm !== "j:" + iso) { disarm(); pendingRm = "j:" + iso; renderDayFrame(); renderSummary(); return; }
          day.livreurs = day.livreurs.filter(function (x) { return x.livreurId !== id; });
          if (!day.livreurs.length) saisie.days = saisie.days.filter(function (d) { return d.date !== iso; });
          disarm();
          renderAll();
        });
      });
    }

    function renderBodyDate() {
      var day = activeDay();
      var body = q("#smBody");
      if (!day) { body.innerHTML = ""; return; }
      body.innerHTML =
        '<div class="sm-cols">' +
          '<div class="sm-col">' +
            '<label class="sm-label">Livreurs <span class="sm-label-sub">— ' + LM.escapeHtml(saisieDateLabel(day.date)) + '</span></label>' +
            '<div class="sm-search"><span class="sm-search-ic">' + LM.icon("search") + '</span><input type="text" class="sm-input" id="smLivSearch" placeholder="Rechercher un livreur…" autocomplete="off" /><div class="sm-drop" id="smLivDrop" hidden></div></div>' +
            '<div class="sm-frame" id="smLivFrame"></div>' +
          '</div>' +
          '<div class="sm-col">' +
            '<label class="sm-label" id="smEntLabel">Entrepôts</label>' +
            '<div class="sm-search"><span class="sm-search-ic">' + LM.icon("search") + '</span><input type="text" class="sm-input" id="smEntSearch" placeholder="Rechercher un entrepôt…" autocomplete="off" /><div class="sm-drop" id="smEntDrop" hidden></div></div>' +
            '<div class="sm-frame" id="smEntFrame"></div>' +
          '</div>' +
        '</div>';
      renderLivFrame();
      renderEntFrame();
      bindSearch(q("#smLivSearch"), q("#smLivDrop"), livItems, pickLivreur);
      bindSearch(q("#smEntSearch"), q("#smEntDrop"), entItems, pickEntrepot);
    }

    // ------------------------------------------------------------------ cadre livreurs
    function renderLivFrame() {
      var day = activeDay();
      var frame = q("#smLivFrame");
      if (!frame || !day) return;
      if (!day.livreurs.length) {
        frame.innerHTML = '<div class="sm-empty">Aucun livreur pour cette date.<br />Recherchez un livreur ci-dessus pour l\'ajouter.</div>';
        return;
      }
      var activeId = saisie.activeLiv[day.date];
      frame.innerHTML = day.livreurs.map(function (lv) {
        var l = DB.get("livreurs", lv.livreurId);
        var name = l ? DB.livreurNomComplet(l) : "Livreur supprimé";
        var cmd = 0;
        lv.entrepots.forEach(function (r) { cmd += saisieNum(r.nbLivraisons); });
        var meta = lv.entrepots.length
          ? lv.entrepots.length + ' entrepôt' + (lv.entrepots.length > 1 ? 's' : '') + ' · ' + cmd + ' commande' + (cmd > 1 ? 's' : '')
          : 'Aucun entrepôt';
        var warn = l ? saisieLivreurWarn(l, day.date) : "";
        var hasData = lv.entrepots.length > 0;
        var armed = pendingRm === "l:" + lv.livreurId;
        return '<div class="sm-liv' + (lv.livreurId === activeId ? ' active' : '') + (lv.entrepots.length ? '' : ' sm-liv-empty') + '" data-smliv="' + lv.livreurId + '" tabindex="0" role="button">' +
          '<div class="sm-liv-main"><span class="sm-liv-name">' + LM.escapeHtml(name) + '</span>' +
          '<span class="sm-liv-meta">' + meta + '</span>' +
          (warn ? '<span class="badge badge-warning sm-liv-warn">' + LM.escapeHtml(warn) + '</span>' : '') + '</div>' +
          (armed
            ? '<button type="button" class="sm-x sm-x-confirm" data-smlivrm="' + lv.livreurId + '">Retirer ?</button>'
            : '<button type="button" class="sm-x" data-smlivrm="' + lv.livreurId + '" title="Retirer ce livreur">' + LM.icon("close") + '</button>') +
          '</div>';
      }).join("");

      frame.querySelectorAll("[data-smliv]").forEach(function (card) {
        function select() {
          saisie.activeLiv[day.date] = card.getAttribute("data-smliv");
          disarm();
          renderLivFrame();
          renderEntFrame();
          renderSummary();
        }
        card.addEventListener("click", select);
        card.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(); } });
      });
      frame.querySelectorAll("[data-smlivrm]").forEach(function (b) {
        b.addEventListener("click", function (e) {
          e.stopPropagation();
          var id = b.getAttribute("data-smlivrm");
          var lv = saisieFindLiv(day, id);
          if (!lv) return;
          var hasData = lv.entrepots.some(saisieRowHasData);
          if (hasData && pendingRm !== "l:" + id) { disarm(); pendingRm = "l:" + id; renderLivFrame(); renderSummary(); return; }
          day.livreurs = day.livreurs.filter(function (x) { return x.livreurId !== id; });
          if (saisie.activeLiv[day.date] === id) saisie.activeLiv[day.date] = day.livreurs.length ? day.livreurs[0].livreurId : null;
          disarm();
          renderLivFrame(); renderEntFrame(); renderTabs(); renderSummary();
        });
      });
    }

    function livItems() {
      var day = activeDay();
      if (!day) return [];
      return DB.list("livreurs").filter(function (l) { return !saisieFindLiv(day, l.id); }).map(function (l) {
        var ents = (Array.isArray(l.entrepotIds) ? l.entrepotIds : []).map(function (id) { return DB.entrepotNom(id); }).filter(function (x) { return !!x; });
        return { id: l.id, label: DB.livreurNomComplet(l), sub: ents.join(", "), warn: saisieLivreurWarn(l, day.date) };
      }).sort(function (a, b) { return a.label.localeCompare(b.label, "fr"); });
    }

    function pickLivreur(item) {
      var day = activeDay();
      if (!day) return;
      saisieAddLivreur(day, item.id);
      saisie.activeLiv[day.date] = item.id;
      disarm();
      var inp = q("#smLivSearch");
      inp.value = "";
      renderLivFrame(); renderEntFrame(); renderTabs(); renderSummary();
      q("#smEntSearch").focus();
    }

    // ------------------------------------------------------------------ cadre entrepôts
    function renderEntFrame() {
      var day = activeDay();
      var frame = q("#smEntFrame");
      var label = q("#smEntLabel");
      var search = q("#smEntSearch");
      if (isLivMode() && frame && (!day || !activeLivEntry())) {
        label.innerHTML = 'Entrepôts';
        search.disabled = true;
        search.placeholder = "Choisissez d'abord un jour";
        frame.innerHTML = '<div class="sm-empty">Ajoutez des jours, puis cliquez sur un jour<br />pour saisir ses entrepôts.</div>';
        return;
      }
      if (!frame || !day) return;
      var lv = activeLivEntry();
      if (!lv) {
        label.innerHTML = 'Entrepôts';
        search.disabled = true;
        search.placeholder = "Choisissez d'abord un livreur";
        frame.innerHTML = '<div class="sm-empty">' + (day.livreurs.length
          ? 'Cliquez sur un livreur dans le cadre de gauche<br />pour saisir ses entrepôts.'
          : 'Ajoutez un livreur à gauche pour commencer.') + '</div>';
        return;
      }
      var l = DB.get("livreurs", lv.livreurId);
      label.innerHTML = 'Entrepôts <span class="sm-label-sub">— ' + LM.escapeHtml(isLivMode() ? saisieDateLabel(day.date) : (l ? DB.livreurNomComplet(l) : "Livreur supprimé")) + '</span>';
      search.disabled = false;
      search.placeholder = "Rechercher un entrepôt…";
      if (!lv.entrepots.length) {
        frame.innerHTML = '<div class="sm-empty">Aucun entrepôt pour ce livreur.<br />Recherchez un entrepôt ci-dessus pour l\'ajouter.</div>';
        return;
      }
      frame.innerHTML = lv.entrepots.map(function (r) {
        var ent = DB.get("entrepots", r.entrepotId);
        var already = saisieJournalCount(day.date, lv.livreurId, r.entrepotId);
        var armed = pendingRm === "e:" + r.uid;
        var field = function (key, lbl, attrs, cls) {
          return '<label class="sm-f' + (cls ? ' ' + cls : '') + '"><span>' + lbl + '</span><input type="number" ' + attrs + ' class="sm-num' + (r.errField === key ? ' input-error' : '') + '" data-smf="' + key + '" data-smrow="' + r.uid + '" value="' + LM.escapeHtml(r[key]) + '" /></label>';
        };
        return '<div class="sm-ent">' +
          '<div class="sm-ent-head"><div><span class="sm-ent-name">' + LM.escapeHtml(ent ? ent.nom : "Entrepôt supprimé") + '</span>' +
            (r.auto ? '<span class="badge badge-muted" title="Ajouté avec les entrepôts habituels du livreur — ignoré à l\'import s\'il reste vide">Auto</span> ' : '') + (already ? '<span class="badge badge-warning sm-ent-dup" title="Des livraisons existent déjà au journal pour ce livreur, cet entrepôt et cette date">Déjà ' + already + ' au journal</span>' : '') + '</div>' +
            (armed
              ? '<button type="button" class="sm-x sm-x-confirm" data-smentrm="' + r.uid + '">Retirer ?</button>'
              : '<button type="button" class="sm-x" data-smentrm="' + r.uid + '" title="Retirer cet entrepôt">' + LM.icon("close") + '</button>') +
          '</div>' +
          '<div class="sm-ent-grid">' +
            field("nbLivraisons", "Commandes *", 'min="0" step="1"') +
            field("nbBacs", "Bacs", 'min="0" step="1"') +
            field("km", "Distance (km)", 'min="0" step="0.1"') +
            field("nbEnAvance", "En avance", 'min="0" step="1"', "sm-f-early") +
            field("nbALHeure", "À l\'heure", 'min="0" step="1"', "sm-f-ontime") +
            field("retards", "Retards", 'min="0" step="1"', "sm-f-late") +
          '</div>' +
          '<div class="sm-ent-hint" data-smhint="' + r.uid + '"></div>' +
        '</div>';
      }).join("");

      lv.entrepots.forEach(function (r) { refreshHint(r); });
      frame.querySelectorAll(".sm-num").forEach(function (inp) {
        inp.addEventListener("input", function () {
          var row = findRow(inp.getAttribute("data-smrow"));
          if (!row) return;
          row[inp.getAttribute("data-smf")] = inp.value;
          row.errField = null;
          inp.classList.remove("input-error");
          disarm();
          refreshHint(row);
          renderLeft(); renderTabs(); renderSummary();
        });
      });
      frame.querySelectorAll("[data-smentrm]").forEach(function (b) {
        b.addEventListener("click", function () {
          var id = b.getAttribute("data-smentrm");
          var row = findRow(id);
          if (!row) return;
          if (saisieRowHasData(row) && pendingRm !== "e:" + id) { disarm(); pendingRm = "e:" + id; renderEntFrame(); renderSummary(); return; }
          lv.entrepots = lv.entrepots.filter(function (x) { return x.uid !== id; });
          disarm();
          renderLeft(); renderEntFrame(); renderTabs(); renderSummary();
        });
      });
    }

    // Ligne d'aide sous les champs d'une carte : combien de commandes restent sans classement
    // (en avance / à l'heure / en retard), avec un raccourci pour mettre le reste « à l'heure ».
    function refreshHint(row) {
      var el = q('[data-smhint="' + row.uid + '"]');
      if (!el) return;
      var started = row.nbEnAvance !== "" || row.nbALHeure !== "" || row.retards !== "";
      if (row.nbLivraisons === "" || !started) { el.innerHTML = ""; return; }
      var cmd = saisieNum(row.nbLivraisons);
      var rest = cmd - saisieNum(row.nbEnAvance) - saisieNum(row.nbALHeure) - saisieNum(row.retards);
      if (rest > 0) {
        el.innerHTML = '<span>' + rest + ' commande' + (rest > 1 ? 's' : '') + ' non classée' + (rest > 1 ? 's' : '') + '</span> <button type="button" class="sm-link" data-smfill="' + row.uid + '">Mettre le reste « à l\'heure »</button>';
        el.className = "sm-ent-hint";
        var b = el.querySelector("[data-smfill]");
        if (b) b.addEventListener("click", function () {
          row.nbALHeure = String(saisieNum(row.nbALHeure) + rest);
          row.errField = null;
          var inp = q('[data-smrow="' + row.uid + '"][data-smf="nbALHeure"]');
          if (inp) { inp.value = row.nbALHeure; inp.classList.remove("input-error"); }
          refreshHint(row);
        });
      } else if (rest < 0) {
        el.className = "sm-ent-hint sm-ent-hint-bad";
        el.innerHTML = '<span>Trop élevé : ' + (-rest) + ' de plus que le nombre de commandes</span>';
      } else {
        el.className = "sm-ent-hint sm-ent-hint-ok";
        el.innerHTML = '<span>Toutes les commandes sont classées ✓</span>';
      }
    }

    function findRow(rowUid) {
      var lv = activeLivEntry();
      if (!lv) return null;
      for (var i = 0; i < lv.entrepots.length; i++) { if (lv.entrepots[i].uid === rowUid) return lv.entrepots[i]; }
      return null;
    }

    function entItems() {
      var lv = activeLivEntry();
      if (!lv) return [];
      var l = DB.get("livreurs", lv.livreurId);
      var taken = {};
      lv.entrepots.forEach(function (r) { taken[r.entrepotId] = true; });
      return DB.list("entrepots").filter(function (e) { return !taken[e.id]; }).map(function (e) {
        var mine = l ? DB.livreurAEntrepot(l, e.id) : false;
        return { id: e.id, label: e.nom, sub: mine ? "Rattaché au livreur" : (e.ville || ""), mine: mine };
      }).sort(function (a, b) {
        if (a.mine !== b.mine) return a.mine ? -1 : 1;
        return a.label.localeCompare(b.label, "fr");
      });
    }

    function pickEntrepot(item) {
      var lv = activeLivEntry();
      if (!lv) return;
      var row = saisieNewRow(item.id);
      lv.entrepots.push(row);
      disarm();
      var inp = q("#smEntSearch");
      inp.value = "";
      renderLeft(); renderEntFrame(); renderTabs(); renderSummary();
      var first = q('[data-smrow="' + row.uid + '"][data-smf="nbLivraisons"]');
      if (first) { first.focus(); if (first.scrollIntoView) first.scrollIntoView({ block: "nearest" }); }
    }

    // ------------------------------------------------------------------ champ de recherche + liste
    function bindSearch(input, drop, getItems, onPick) {
      var shown = [], hi = 0;
      function paint() {
        if (!shown.length) { drop.innerHTML = '<div class="sm-drop-empty">Aucun résultat</div>'; return; }
        drop.innerHTML = shown.map(function (it, i) {
          return '<div class="sm-opt' + (i === hi ? ' hi' : '') + '" data-i="' + i + '"><span class="sm-opt-main">' + LM.escapeHtml(it.label) +
            (it.warn ? ' <span class="badge badge-warning">' + LM.escapeHtml(it.warn) + '</span>' : '') + '</span>' +
            (it.sub ? '<span class="sm-opt-sub">' + LM.escapeHtml(it.sub) + '</span>' : '') + '</div>';
        }).join("");
        drop.querySelectorAll("[data-i]").forEach(function (o) {
          // mousedown (et non click) : se déclenche avant le blur du champ, qui fermerait la liste
          o.addEventListener("mousedown", function (e) {
            e.preventDefault();
            choose(Number(o.getAttribute("data-i")));
          });
        });
      }
      function refresh() {
        if (input.disabled) return;
        var terms = smNorm(input.value).split(" ").filter(function (t) { return !!t; });
        shown = getItems().filter(function (it) {
          var hay = smNorm(it.label);
          return terms.every(function (t) { return hay.indexOf(t) !== -1; });
        });
        if (hi >= shown.length) hi = 0;
        paint();
        drop.hidden = false;
      }
      function choose(i) {
        var it = shown[i];
        if (!it) return;
        drop.hidden = true;
        onPick(it);
      }
      input.addEventListener("focus", function () { hi = 0; refresh(); });
      input.addEventListener("input", function () { hi = 0; refresh(); });
      input.addEventListener("blur", function () { drop.hidden = true; });
      input.addEventListener("keydown", function (e) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          if (drop.hidden) { refresh(); return; }
          if (!shown.length) return;
          hi = (hi + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length;
          paint();
          var cur = drop.querySelector(".sm-opt.hi");
          if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "nearest" });
        } else if (e.key === "Enter") {
          e.preventDefault();
          if (!drop.hidden) choose(hi);
        } else if (e.key === "Escape" && !drop.hidden) {
          e.stopPropagation();
          drop.hidden = true;
        }
      });
    }

    // ------------------------------------------------------------------ import
    function fail(day, lv, row, field, msg) {
      saisie.activeDate = day.date;
      saisie.activeLiv[day.date] = lv.livreurId;
      saisie.tabLiv = lv.livreurId;
      if (row) row.errField = field;
      disarm();
      renderAll();
      if (row) {
        var inp = q('[data-smrow="' + row.uid + '"][data-smf="' + field + '"]');
        if (inp) { inp.focus(); if (inp.scrollIntoView) inp.scrollIntoView({ block: "nearest" }); }
      }
      LM.toast(msg, "danger");
    }

    function tryImport() {
      var total = saisieTotals();
      if (!total.ent) { LM.toast("Ajoutez au moins un livreur et un entrepôt avant d'importer.", "danger"); return; }
      var records = [];
      for (var i = 0; i < saisie.days.length; i++) {
        var day = saisie.days[i];
        for (var j = 0; j < day.livreurs.length; j++) {
          var lv = day.livreurs[j];
          var l = DB.get("livreurs", lv.livreurId);
          var name = l ? DB.livreurNomComplet(l) : "Livreur supprimé";
          if (lv.entrepots.length && lv.entrepots.every(saisieRowSkippable)) continue;
          if (!lv.entrepots.length) {
            fail(day, lv, null, null, name + " n'a aucun entrepôt le " + DB.fmtDate(day.date) + " : ajoutez-en un ou retirez ce livreur.");
            return;
          }
          for (var k = 0; k < lv.entrepots.length; k++) {
            var r = lv.entrepots[k];
            if (saisieRowSkippable(r)) continue;
            var cmd = r.nbLivraisons;
            if (cmd === "" || isNaN(Number(cmd)) || Number(cmd) < 0) {
              fail(day, lv, r, "nbLivraisons", "Renseignez le nombre de commandes (" + name + ", " + DB.fmtDate(day.date) + ").");
              return;
            }
            var neg = ["nbBacs", "retards", "km"].filter(function (f) { return r[f] !== "" && (isNaN(Number(r[f])) || Number(r[f]) < 0); })[0];
            if (neg) {
              fail(day, lv, r, neg, "Valeur invalide pour " + name + " (" + DB.fmtDate(day.date) + ") : un nombre positif est attendu.");
              return;
            }
            var neg2 = ["nbEnAvance", "nbALHeure"].filter(function (f) { return r[f] !== "" && (isNaN(Number(r[f])) || Number(r[f]) < 0); })[0];
            if (neg2) {
              fail(day, lv, r, neg2, "Valeur invalide pour " + name + " (" + DB.fmtDate(day.date) + ") : un nombre positif est attendu.");
              return;
            }
            if (saisieNum(r.retards) > Number(cmd)) {
              fail(day, lv, r, "retards", "Le nombre de retards ne peut pas dépasser le nombre de commandes (" + name + ", " + DB.fmtDate(day.date) + ").");
              return;
            }
            if (saisieNum(r.nbEnAvance) + saisieNum(r.nbALHeure) + saisieNum(r.retards) > Number(cmd)) {
              fail(day, lv, r, "nbALHeure", "En avance + à l'heure + en retard dépasse le nombre de commandes (" + name + ", " + DB.fmtDate(day.date) + ").");
              return;
            }
            var ent = DB.get("entrepots", r.entrepotId);
            var rec = {
              date: day.date,
              entrepotId: r.entrepotId, entrepotNom: ent ? ent.nom : null,
              livreurId: lv.livreurId, livreurNom: l ? name : null,
              nbLivraisons: Number(cmd) || 0,
              nbBacs: saisieNum(r.nbBacs),
              km: saisieNum(r.km),
              incidents: saisieNum(r.retards),
              commentaire: "",
              source: "manuel"
            };
            // En avance / à l'heure : enregistrés seulement si l'un des deux est renseigné
            // (sinon la ponctualité n'est pas suivie pour cette entrée, comme pour un import Excel).
            if (r.nbEnAvance !== "" || r.nbALHeure !== "") { rec.nbEnAvance = saisieNum(r.nbEnAvance); rec.nbALHeure = saisieNum(r.nbALHeure); }
            records.push(rec);
          }
        }
      }

      DB.bulkAdd("livraisons", records);
      DB.logHistorique("Analyse", "ajout", records.length > 1 ? "Ajout manuel de " + records.length + " entrées au journal des livraisons" : "Ajout manuel d'une entrée au journal des livraisons");

      // Chaque ligne où « Retards » est renseigné (> 0) crée automatiquement le signalement
      // correspondant (même mécanisme que « Gérer le retard » de la page Retards).
      var nbAvecRetard = 0;
      records.forEach(function (rec) {
        if (rec.incidents > 0) {
          DB.upsertRetard(rec.id, { nbLivraisonsRetard: rec.incidents });
          nbAvecRetard++;
        }
      });
      if (nbAvecRetard) {
        DB.logHistorique("Retards", "ajout", nbAvecRetard > 1 ?
          "Création automatique de " + nbAvecRetard + " signalements de retard depuis la saisie manuelle (page Analyse)" :
          "Création automatique d'un signalement de retard depuis la saisie manuelle (page Analyse)");
      }

      var msg = records.length > 1 ? records.length + " entrées ajoutées au journal." : "Entrée ajoutée au journal.";
      if (nbAvecRetard) msg += " " + nbAvecRetard + " signalement(s) de retard créé(s) automatiquement.";
      saisieReset();
      LM.closeModal();
      LM.toast(msg, "success");
      render(document.getElementById("content"));
    }
  }

  // ---------------- Historique ----------------
  var SOURCE_BADGES = { manuel: { label: "Manuel", cls: "badge-info" }, import: { label: "Import", cls: "badge-success" }, demo: { label: "Démo", cls: "badge-muted" } };

  // Applique les filtres locaux (date / entrepôt / livreur) de l'onglet Historique. Le mode de
  // date "toutes" reprend la "Période d'analyse" globale ; "unique"/"periode" la remplacent pour
  // cet onglet uniquement (sans toucher aux KPI/graphiques des autres onglets).
  function historiqueFilteredRows() {
    var base;
    if (histDateMode === "unique" && histDateSingle) {
      base = livraisonsInRange(histDateSingle, histDateSingle);
    } else if (histDateMode === "periode" && histDateStart && histDateEnd) {
      base = livraisonsInRange(histDateStart, histDateEnd);
    } else {
      base = livraisonsInRange(period.start, period.end);
    }
    if (histEntIds) {
      var entSet = {}; histEntIds.forEach(function (id) { entSet[id] = true; });
      base = base.filter(function (r) { return !!entSet[r.entrepotId || UNASSIGNED]; });
    }
    if (histLivIds) {
      var livSet = {}; histLivIds.forEach(function (id) { livSet[id] = true; });
      base = base.filter(function (r) { return !!livSet[r.livreurId || UNASSIGNED]; });
    }
    return base;
  }

  function renderHistoriqueTab(panel) {
    var batches = DB.list("importBatches").slice().reverse();
    var entrepots = DB.list("entrepots");
    var livreurs = DB.list("livreurs").slice().sort(function (a, b) { return DB.livreurNomComplet(a).localeCompare(DB.livreurNomComplet(b), "fr"); });
    var hasUnassignedEnt = DB.list("livraisons").some(function (r) { return !r.entrepotId; });
    var hasUnassignedLiv = DB.list("livraisons").some(function (r) { return !r.livreurId; });
    var all = historiqueFilteredRows().sort(function (a, b) { return b.date.localeCompare(a.date); });
    var totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
    if (journalPage > totalPages) journalPage = totalPages;
    var pageRows = all.slice((journalPage - 1) * PAGE_SIZE, journalPage * PAGE_SIZE);

    // Ne garde en sélection que les entrées encore présentes dans la période/les filtres affichés :
    // évite de supprimer "à l'aveugle" des lignes qui ne sont plus visibles après un changement.
    var allIds = {};
    all.forEach(function (r) { allIds[r.id] = true; });
    Object.keys(selectedIds).forEach(function (id) { if (!allIds[id]) delete selectedIds[id]; });

    var selectedCount = Object.keys(selectedIds).length;
    var pageAllSelected = pageRows.length > 0 && pageRows.every(function (r) { return selectedIds[r.id]; });
    var filtersActive = histDateMode !== "toutes" || histEntIds !== null || histLivIds !== null;

    panel.innerHTML =
      '<div style="margin-top:14px;">' +
      (batches.length ? (
        '<h3>Imports précédents</h3>' +
        '<div class="table-wrap" style="margin-bottom:20px;"><table><thead><tr><th>Fichier</th><th>Date d\'import</th><th class="num">Lignes</th><th></th></tr></thead><tbody>' +
        batches.map(function (b) {
          return '<tr><td>' + LM.escapeHtml(b.fichier) + '</td><td>' + new Date(b.date).toLocaleString("fr-FR") + '</td><td class="num">' + b.nbLignes + '</td>' +
            '<td class="actions"><button class="btn btn-ghost btn-sm" data-undo="' + b.id + '">Annuler cet import</button></td></tr>';
        }).join("") + '</tbody></table></div>'
      ) : "") +
      '<div class="card" style="margin-bottom:18px;">' +
        '<div class="flex-between" style="margin-bottom:4px;">' +
          '<h3 style="margin:0;">Filtrer le journal</h3>' +
          (filtersActive ? '<button type="button" class="text-link" id="histFilterResetBtn">Réinitialiser les filtres</button>' : "") +
        '</div>' +
        '<div class="form-row" style="align-items:flex-end;">' +
          '<div class="field mb-0"><label>Trier / filtrer par date</label><select id="histDateModeSelect">' +
            '<option value="toutes"' + (histDateMode === "toutes" ? " selected" : "") + '>Période d\'analyse sélectionnée ci-dessus</option>' +
            '<option value="unique"' + (histDateMode === "unique" ? " selected" : "") + '>Une date précise</option>' +
            '<option value="periode"' + (histDateMode === "periode" ? " selected" : "") + '>Une période personnalisée</option>' +
          '</select></div>' +
          (histDateMode === "unique" ?
            '<div class="field mb-0"><label>Date</label><input type="date" id="histDateSingleInput" value="' + (histDateSingle || "") + '" /></div>'
            : "") +
          (histDateMode === "periode" ?
            '<div class="field mb-0"><label>Du</label><input type="date" id="histDateStartInput" value="' + (histDateStart || "") + '" /></div>' +
            '<div class="field mb-0"><label>Au</label><input type="date" id="histDateEndInput" value="' + (histDateEnd || "") + '" /></div>'
            : "") +
          (histDateMode !== "toutes" ? '<div class="field mb-0"><button type="button" class="btn btn-secondary btn-sm" id="histDateApplyBtn">Appliquer</button></div>' : "") +
        '</div>' +
        '<div class="form-row">' +
          '<div class="field mb-0"><label>Entrepôt(s)</label><select id="histEntFilter" multiple size="4">' +
            entrepots.map(function (e) {
              var sel = histEntIds === null || histEntIds.indexOf(e.id) !== -1;
              return '<option value="' + e.id + '"' + (sel ? " selected" : "") + '>' + LM.escapeHtml(e.nom) + '</option>';
            }).join("") +
            (hasUnassignedEnt ? '<option value="' + UNASSIGNED + '"' + ((histEntIds === null || histEntIds.indexOf(UNASSIGNED) !== -1) ? " selected" : "") + '>Non reconnu / non renseigné</option>' : "") +
          '</select><div class="hint">Tous sélectionnés par défaut. Ctrl/Cmd + clic pour affiner.</div></div>' +
          '<div class="field mb-0"><label>Livreur(s)</label><select id="histLivFilter" multiple size="4">' +
            livreurs.map(function (l) {
              var sel = histLivIds === null || histLivIds.indexOf(l.id) !== -1;
              return '<option value="' + l.id + '"' + (sel ? " selected" : "") + '>' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</option>';
            }).join("") +
            (hasUnassignedLiv ? '<option value="' + UNASSIGNED + '"' + ((histLivIds === null || histLivIds.indexOf(UNASSIGNED) !== -1) ? " selected" : "") + '>Non renseigné</option>' : "") +
          '</select><div class="hint">Tous sélectionnés par défaut. Ctrl/Cmd + clic pour affiner.</div></div>' +
        '</div>' +
      '</div>' +
      '<h3>Journal (' + all.length + ' entrée(s)' + (filtersActive ? " filtrée(s)" : " sur la période") + ')</h3>' +
      '<div class="table-toolbar' + (selectedCount > 0 ? " has-selection" : "") + '">' +
        '<label class="select-all-label' + (pageRows.length ? "" : " disabled") + '">' +
          '<input type="checkbox" id="selectAllRows"' + (pageAllSelected ? " checked" : "") + (pageRows.length ? "" : " disabled") + ' />' +
          '<span>Tout sélectionner (page)</span>' +
        '</label>' +
        (selectedCount > 0 ?
          '<div class="selection-actions">' +
            '<span class="selection-count">' + selectedCount + ' sélectionnée(s)</span>' +
            '<button type="button" class="text-link" id="btnClearSelection">Désélectionner</button>' +
            '<button type="button" class="btn btn-danger btn-sm" id="btnDeleteSelection">' + LM.icon("trash") + ' Supprimer la sélection</button>' +
          '</div>' : "") +
      '</div>' +
      '<div class="table-wrap"><table><thead><tr>' +
        '<th style="width:34px;"></th>' +
        '<th>Date</th><th>Entrepôt</th><th>Livreur</th><th class="num">Livraisons</th><th class="num">Bacs</th><th class="num">Km</th><th class="num">En avance</th><th class="num">À l\'heure</th><th class="num">Incidents</th><th>Source</th><th></th>' +
      '</tr></thead><tbody id="histBody"></tbody></table></div>' +
      '<div class="flex gap-10" style="margin-top:14px;align-items:center;justify-content:flex-end;">' +
        '<button class="btn btn-secondary btn-sm" id="prevPage"' + (journalPage <= 1 ? " disabled" : "") + '>Précédent</button>' +
        '<span class="text-sm">Page ' + journalPage + ' / ' + totalPages + '</span>' +
        '<button class="btn btn-secondary btn-sm" id="nextPage"' + (journalPage >= totalPages ? " disabled" : "") + '>Suivant</button>' +
      '</div>' +
      '</div>';

    var histBody = document.getElementById("histBody");
    if (!pageRows.length) {
      histBody.innerHTML = '<tr class="empty-row"><td colspan="12">Aucune entrée sur cette période.</td></tr>';
    } else {
      histBody.innerHTML = pageRows.map(function (r) {
        var badge = SOURCE_BADGES[r.source] || SOURCE_BADGES.manuel;
        return '<tr>' +
          '<td><input type="checkbox" data-select-row="' + r.id + '"' + (selectedIds[r.id] ? " checked" : "") + ' /></td>' +
          '<td>' + DB.fmtDate(r.date) + '</td>' +
          '<td>' + LM.escapeHtml(entrepotLabel(r)) + '</td>' +
          '<td>' + LM.escapeHtml(livreurLabel(r)) + '</td>' +
          '<td class="num">' + DB.fmtNum(r.nbLivraisons) + '</td>' +
          '<td class="num">' + DB.fmtNum(r.nbBacs) + '</td>' +
          '<td class="num">' + DB.fmtNum(r.km) + '</td>' +
          '<td class="num">' + (r.nbEnAvance != null ? DB.fmtNum(r.nbEnAvance) : '<span class="text-faint">—</span>') + '</td>' +
          '<td class="num">' + (r.nbALHeure != null ? DB.fmtNum(r.nbALHeure) : '<span class="text-faint">—</span>') + '</td>' +
          '<td class="num">' + DB.fmtNum(r.incidents) + '</td>' +
          '<td><span class="badge ' + badge.cls + '">' + badge.label + '</span></td>' +
          '<td class="actions">' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-view="' + r.id + '" title="Voir le détail">' + LM.icon("eye") + '</button>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-del="' + r.id + '" title="Supprimer">' + LM.icon("trash") + '</button>' +
          '</td>' +
        '</tr>';
      }).join("");
      histBody.querySelectorAll("[data-view]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var r = DB.get("livraisons", btn.getAttribute("data-view"));
          if (r) openLivraisonDetailModal(r, function () { render(document.getElementById("content")); });
        });
      });
      histBody.querySelectorAll("[data-del]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var id = btn.getAttribute("data-del");
          LM.confirmDialog("Supprimer cette entrée du journal ?", function () {
            DB.remove("livraisons", id);
            delete selectedIds[id];
            LM.toast("Entrée supprimée.", "success");
            render(document.getElementById("content"));
          });
        });
      });
      histBody.querySelectorAll("[data-select-row]").forEach(function (cb) {
        cb.addEventListener("change", function () {
          var id = cb.getAttribute("data-select-row");
          if (cb.checked) selectedIds[id] = true; else delete selectedIds[id];
          renderJournalTab();
        });
      });
    }

    var selectAllRows = document.getElementById("selectAllRows");
    if (selectAllRows) {
      selectAllRows.addEventListener("change", function () {
        pageRows.forEach(function (r) {
          if (selectAllRows.checked) selectedIds[r.id] = true; else delete selectedIds[r.id];
        });
        renderJournalTab();
      });
    }

    var btnClearSelection = document.getElementById("btnClearSelection");
    if (btnClearSelection) {
      btnClearSelection.addEventListener("click", function () {
        selectedIds = {};
        renderJournalTab();
      });
    }

    var btnDeleteSelection = document.getElementById("btnDeleteSelection");
    if (btnDeleteSelection) {
      btnDeleteSelection.addEventListener("click", function () {
        var ids = Object.keys(selectedIds);
        if (!ids.length) return;
        var rowsToDelete = all.filter(function (r) { return selectedIds[r.id]; });
        var dates = rowsToDelete.map(function (r) { return r.date; }).sort();
        var rangeMsg = dates.length ? (" du " + DB.fmtDate(dates[0]) + " au " + DB.fmtDate(dates[dates.length - 1])) : "";
        LM.confirmDialog(
          "Supprimer définitivement <strong>" + ids.length + " entrée(s)</strong> du journal" + rangeMsg + " ? Cette action est irréversible.",
          function () {
            var removed = DB.bulkRemove("livraisons", ids);
            selectedIds = {};
            DB.logHistorique("Analyse", "suppression", "Suppression de " + removed + " entrée(s) du journal des livraisons" + rangeMsg);
            LM.toast(removed + " entrée(s) supprimée(s).", "success");
            render(document.getElementById("content"));
          }
        );
      });
    }

    panel.querySelectorAll("[data-undo]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var id = btn.getAttribute("data-undo");
        LM.confirmDialog("Annuler cet import supprimera toutes les lignes qu'il a créées. Continuer ?", function () {
          var data = DB.getData();
          var batch = data.importBatches.filter(function (b) { return b.id === id; })[0];
          data.livraisons = data.livraisons.filter(function (r) { return r.importBatchId !== id; });
          data.importBatches = data.importBatches.filter(function (b) { return b.id !== id; });
          DB.save();
          DB.logHistorique("Analyse", "suppression", "Annulation de l'import " + (batch ? batch.fichier : id) + (batch ? " (" + batch.nbLignes + " ligne(s))" : ""));
          LM.toast("Import annulé.", "success");
          render(document.getElementById("content"));
        });
      });
    });

    var prevBtn = document.getElementById("prevPage"), nextBtn = document.getElementById("nextPage");
    if (prevBtn) prevBtn.addEventListener("click", function () { journalPage--; renderJournalTab(); });
    if (nextBtn) nextBtn.addEventListener("click", function () { journalPage++; renderJournalTab(); });

    var histDateModeSelect = document.getElementById("histDateModeSelect");
    if (histDateModeSelect) {
      histDateModeSelect.addEventListener("change", function () {
        histDateMode = histDateModeSelect.value;
        journalPage = 1;
        renderJournalTab();
      });
    }
    var histDateApplyBtn = document.getElementById("histDateApplyBtn");
    if (histDateApplyBtn) {
      histDateApplyBtn.addEventListener("click", function () {
        if (histDateMode === "unique") {
          var v = document.getElementById("histDateSingleInput").value;
          if (!v) { LM.toast("Merci de choisir une date.", "danger"); return; }
          histDateSingle = v;
        } else if (histDateMode === "periode") {
          var s = document.getElementById("histDateStartInput").value;
          var e = document.getElementById("histDateEndInput").value;
          if (!s || !e || s > e) { LM.toast("Plage de dates invalide.", "danger"); return; }
          histDateStart = s; histDateEnd = e;
        }
        journalPage = 1;
        renderJournalTab();
      });
    }
    var histEntFilter = document.getElementById("histEntFilter");
    if (histEntFilter) {
      histEntFilter.addEventListener("change", function () {
        var opts = Array.prototype.slice.call(histEntFilter.selectedOptions).map(function (o) { return o.value; });
        histEntIds = (opts.length === histEntFilter.options.length) ? null : opts;
        journalPage = 1;
        renderJournalTab();
      });
    }
    var histLivFilter = document.getElementById("histLivFilter");
    if (histLivFilter) {
      histLivFilter.addEventListener("change", function () {
        var opts = Array.prototype.slice.call(histLivFilter.selectedOptions).map(function (o) { return o.value; });
        histLivIds = (opts.length === histLivFilter.options.length) ? null : opts;
        journalPage = 1;
        renderJournalTab();
      });
    }
    var histFilterResetBtn = document.getElementById("histFilterResetBtn");
    if (histFilterResetBtn) {
      histFilterResetBtn.addEventListener("click", function () {
        histDateMode = "toutes"; histDateSingle = DB.todayISO(); histDateStart = null; histDateEnd = null;
        histEntIds = null; histLivIds = null;
        journalPage = 1;
        renderJournalTab();
      });
    }
  }

  function kpi(iconName, label, value, extraHtml) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div>' + (extraHtml || "") + '</div>';
  }

  function miniStat(label, value) {
    return '<div><div class="text-sm text-faint">' + label + '</div><div style="font-weight:700;font-size:1.05rem;">' + value + '</div></div>';
  }

  // ------------------------------------------------------------------
  // Fiche détaillée d'une entrée du journal ("Voir") : pop-up à onglets permettant de
  // modifier l'entrée, de gérer les primes ponctuelles du livreur pour cette journée et de
  // consulter un récapitulatif de l'activité de la journée tous entrepôts confondus.
  // Exposée via window.LMApp.openLivraisonDetail pour être réutilisée par d'autres pages
  // (ex : Performance livreurs) sans dépendre du render() propre à cette page : l'appelant
  // fournit son propre callback onChange plutôt que de coder en dur un rafraîchissement.
  // ------------------------------------------------------------------
  function openLivraisonDetailModal(record, onChange) {
    if (!record) return;
    var activeTab = "info";
    var modalRef = null;

    LM.openModal({
      title: "Détail de la livraison — " + DB.fmtDate(record.date),
      wide: true,
      bodyHtml:
        '<div class="tabs">' +
          '<button type="button" class="tab-btn active" data-dtab="info">Informations</button>' +
          '<button type="button" class="tab-btn" data-dtab="primes">Primes</button>' +
          '<button type="button" class="tab-btn" data-dtab="recap">Récapitulatif du jour</button>' +
        '</div>' +
        '<div id="detailPanel"></div>',
      onMount: function (modal) {
        modalRef = modal;
        modal.querySelectorAll("[data-dtab]").forEach(function (tabBtn) {
          tabBtn.addEventListener("click", function () {
            activeTab = tabBtn.getAttribute("data-dtab");
            modal.querySelectorAll("[data-dtab]").forEach(function (b) { b.classList.toggle("active", b === tabBtn); });
            renderActivePanel();
          });
        });
        renderActivePanel();
      }
    });

    function refreshAfterChange() {
      record = DB.get("livraisons", record.id) || record;
      if (typeof onChange === "function") onChange();
    }

    function renderActivePanel() {
      if (!modalRef) return;
      var panel = modalRef.querySelector("#detailPanel");
      if (!panel) return; // la modale a été fermée entre temps
      if (activeTab === "info") renderInfoTab(panel);
      else if (activeTab === "primes") renderPrimesTab(panel);
      else renderRecapTab(panel);
    }

    // ---------------- Onglet Informations ----------------
    function renderInfoTab(panel) {
      var entrepots = DB.list("entrepots");
      var livreurs = DB.list("livreurs");
      var badge = SOURCE_BADGES[record.source] || SOURCE_BADGES.manuel;
      var extras = [
        record.tournee ? "Tournée " + LM.escapeHtml(record.tournee) : "",
        record.sequence ? "séq. " + LM.escapeHtml(record.sequence) : "",
        record.client ? LM.escapeHtml(record.client) : "",
        [record.adresse, record.codePostal, record.ville].filter(Boolean).map(function (s) { return LM.escapeHtml(s); }).join(" ")
      ].filter(Boolean).join(" — ");
      // Le champ "Retards" reflète et met à jour le signalement lié (DB.retardPourLivraison), pas le
      // simple champ historique "incidents" : s'il existe déjà un signalement (ex : créé/complété
      // depuis la page Retards avec ses clients concernés), on affiche et on ne touche qu'à son
      // nombre — les clients/commentaire du signalement restent inchangés.
      var existingRetard = DB.retardPourLivraison(record.id);
      var retardsVal = existingRetard ? (Number(existingRetard.nbLivraisonsRetard) || 0) : (Number(record.incidents) || 0);
      var aucunRetardVal = !!(existingRetard && existingRetard.aucunRetard);

      panel.innerHTML =
        '<div style="margin-top:14px;">' +
        '<p class="text-sm icon-inline">Source : <span class="badge ' + badge.cls + '">' + badge.label + '</span></p>' +
        '<form id="detailInfoForm">' +
          '<div class="form-row">' +
            '<div class="field"><label>Date *</label><input type="date" name="date" value="' + record.date + '" required /></div>' +
            '<div class="field"><label>Entrepôt *</label><select name="entrepotId" required><option value="">Sélectionner…</option>' +
              entrepots.map(function (e) { return '<option value="' + e.id + '"' + (e.id === record.entrepotId ? " selected" : "") + '>' + LM.escapeHtml(e.nom) + '</option>'; }).join("") +
            '</select>' + (!record.entrepotId && record.entrepotNom ? '<div class="hint">Nom brut importé : « ' + LM.escapeHtml(record.entrepotNom) + ' » (non reconnu)</div>' : '') + '</div>' +
            '<div class="field"><label>Livreur</label><select name="livreurId"><option value="">Non précisé</option>' +
              livreurs.map(function (l) { return '<option value="' + l.id + '"' + (l.id === record.livreurId ? " selected" : "") + '>' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</option>'; }).join("") +
            '</select>' + (!record.livreurId && record.livreurNom ? '<div class="hint">Nom brut importé : « ' + LM.escapeHtml(record.livreurNom) + ' » (non reconnu)</div>' : '') + '</div>' +
          '</div>' +
          '<div class="form-row">' +
            '<div class="field"><label>Nb livraisons *</label><input type="number" min="0" name="nbLivraisons" value="' + (record.nbLivraisons || 0) + '" required /></div>' +
            '<div class="field"><label>Nb bacs</label><input type="number" min="0" name="nbBacs" value="' + (record.nbBacs || 0) + '" /></div>' +
            '<div class="field"><label>Km parcourus</label><input type="number" step="0.1" min="0" name="km" value="' + (record.km || 0) + '" /></div>' +
            '<div class="field"><label>Retards</label><input type="number" min="0" name="retards" id="detailRetardsInput" value="' + retardsVal + '"' + (aucunRetardVal ? " disabled" : "") + ' />' +
              '<label class="checkbox-row" style="margin-top:8px;"><input type="checkbox" name="aucunRetard" id="detailAucunRetardCb"' + (aucunRetardVal ? " checked" : "") + ' /><span>Aucun retard sur cette entrée</span></label>' +
              '<div class="hint">Lié à la page Retards : ' + (aucunRetardVal ? "entrée marquée comme étudiée, sans retard." : (existingRetard ? "mis à jour ici, les clients concernés déjà renseignés sont conservés." : "un signalement y sera créé.")) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="form-row">' +
            '<div class="field"><label>En avance</label><input type="number" min="0" name="nbEnAvance" value="' + (record.nbEnAvance != null ? record.nbEnAvance : "") + '" placeholder="Non renseigné" /></div>' +
            '<div class="field"><label>À l\'heure</label><input type="number" min="0" name="nbALHeure" value="' + (record.nbALHeure != null ? record.nbALHeure : "") + '" placeholder="Non renseigné" /><div class="hint">En avance + à l\'heure + retards ne peut pas dépasser le nombre de livraisons.</div></div>' +
          '</div>' +
          '<div class="field"><label>Commentaire</label><textarea name="commentaire">' + LM.escapeHtml(record.commentaire || "") + '</textarea></div>' +
          (extras ? '<div class="divider"></div><p class="text-sm text-faint">Informations complémentaires de l\'import (non modifiables) : ' + extras + '</p>' : "") +
          '<button type="submit" class="btn btn-primary">' + LM.icon("check") + ' Enregistrer les modifications</button>' +
        '</form>' +
        '</div>';

      var detailRetardsInput = panel.querySelector("#detailRetardsInput");
      var detailAucunRetardCb = panel.querySelector("#detailAucunRetardCb");
      detailAucunRetardCb.addEventListener("change", function () {
        detailRetardsInput.disabled = detailAucunRetardCb.checked;
        if (detailAucunRetardCb.checked) detailRetardsInput.value = "0";
      });

      panel.querySelector("#detailInfoForm").addEventListener("submit", function (e) {
        e.preventDefault();
        var fd = new FormData(e.target);
        var entId = fd.get("entrepotId");
        if (!entId || !fd.get("date") || !fd.get("nbLivraisons")) { LM.toast("Merci de renseigner les champs obligatoires.", "danger"); return; }
        var nbLivraisons = Number(fd.get("nbLivraisons")) || 0;
        var aucunRetard = detailAucunRetardCb.checked;
        var nRetard = 0;
        if (!aucunRetard) {
          nRetard = Number(fd.get("retards"));
          if (!isFinite(nRetard) || nRetard < 0) nRetard = 0;
          if (nRetard > nbLivraisons) { LM.toast("Le nombre de retards ne peut pas dépasser le nombre de livraisons (" + nbLivraisons + ").", "danger"); return; }
        }
        var rawAvance = (fd.get("nbEnAvance") || "").toString().trim(), rawAlh = (fd.get("nbALHeure") || "").toString().trim();
        var nAvance = rawAvance === "" ? null : Number(rawAvance), nAlh = rawAlh === "" ? null : Number(rawAlh);
        if ((nAvance !== null && (!isFinite(nAvance) || nAvance < 0)) || (nAlh !== null && (!isFinite(nAlh) || nAlh < 0))) { LM.toast("En avance / à l'heure : un nombre positif est attendu.", "danger"); return; }
        if ((nAvance || 0) + (nAlh || 0) + nRetard > nbLivraisons) { LM.toast("En avance + à l'heure + retards dépasse le nombre de livraisons (" + nbLivraisons + ").", "danger"); return; }
        var punct = (nAvance === null && nAlh === null) ? { nbEnAvance: null, nbALHeure: null } : { nbEnAvance: nAvance || 0, nbALHeure: nAlh || 0 };
        var ent = DB.get("entrepots", entId);
        var livId = fd.get("livreurId") || null;
        var liv = livId ? DB.get("livreurs", livId) : null;
        DB.update("livraisons", record.id, {
          date: fd.get("date"),
          entrepotId: entId, entrepotNom: ent ? ent.nom : record.entrepotNom,
          livreurId: livId, livreurNom: liv ? DB.livreurNomComplet(liv) : record.livreurNom,
          nbLivraisons: nbLivraisons,
          nbBacs: Number(fd.get("nbBacs")) || 0,
          km: Number(fd.get("km")) || 0,
          incidents: nRetard,
          nbEnAvance: punct.nbEnAvance, nbALHeure: punct.nbALHeure,
          commentaire: (fd.get("commentaire") || "").toString().trim()
        });
        var hadRetard = !!DB.retardPourLivraison(record.id);
        if (hadRetard || nRetard > 0 || aucunRetard) {
          DB.upsertRetard(record.id, { nbLivraisonsRetard: nRetard, aucunRetard: aucunRetard });
          DB.logHistorique("Retards", hadRetard ? "modification" : "ajout", (hadRetard ? "Modification" : "Ajout") + " signalement de retard : livraison du " + DB.fmtDate(fd.get("date")) + " (" + (liv ? DB.livreurNomComplet(liv) : "livreur non précisé") + ") -> " + (aucunRetard ? "aucun retard" : (nRetard + " en retard")));
        }
        LM.toast("Entrée mise à jour.", "success");
        refreshAfterChange();
        renderActivePanel();
      });
    }

    // ---------------- Onglet Primes ----------------
    function renderPrimesTab(panel) {
      if (!record.livreurId) {
        panel.innerHTML =
          '<div class="empty-state" style="margin-top:14px;">' + LM.icon("primes") +
            '<h3>Aucun livreur rattaché</h3>' +
            '<p class="text-sm">Renseignez un livreur reconnu dans l\'onglet <strong>Informations</strong> pour gérer les primes de cette journée.</p>' +
          '</div>';
        return;
      }
      var liv = DB.get("livreurs", record.livreurId);
      var nomLivreur = liv ? DB.livreurNomComplet(liv) : (record.livreurNom || "Livreur");
      var day = DB.computePrimePeriode(record.livreurId, record.date, record.date);
      var allAdj = DB.list("primesAjustements").filter(function (a) { return a.livreurId === record.livreurId; })
        .slice().sort(function (a, b) { return (b.periodeDebut || "").localeCompare(a.periodeDebut || ""); });

      panel.innerHTML =
        '<div style="margin-top:14px;">' +
        '<div class="card" style="background:var(--color-surface-alt);margin-bottom:18px;">' +
          '<h3 style="margin-top:0;">Prime possible — ' + LM.escapeHtml(nomLivreur) + ' — ' + DB.fmtDate(record.date) + '</h3>' +
          '<div class="grid grid-4">' +
            miniStat("Bacs livrés ce jour", DB.fmtNum(day.bacs)) +
            miniStat("Palier atteint", day.tierLabel !== "Aucun" ? day.tierLabel.replace(/\s*\(\d+j\)/, "") : "Aucun") +
            miniStat("Prime barème du jour", DB.fmtEUR(day.bareme)) +
            miniStat("Primes ponctuelles déjà ajoutées", DB.fmtEUR(day.ajustement)) +
          '</div>' +
        '</div>' +
        '<h3>Ajouter une prime ponctuelle pour cette journée</h3>' +
        '<form id="addPrimeForm" class="form-row" style="align-items:flex-end;">' +
          '<div class="field mb-0"><label>Montant (€) — positif = bonus, négatif = malus *</label><input type="number" step="0.01" name="montant" required /></div>' +
          '<div class="field mb-0" style="flex:2;"><label>Motif</label><input type="text" name="motif" placeholder="ex : renfort le week-end, retard non justifié…" /></div>' +
          '<div class="field mb-0"><button type="submit" class="btn btn-primary">' + LM.icon("plus") + ' Ajouter</button></div>' +
        '</form>' +
        '<div class="divider"></div>' +
        '<h3>Historique des primes ponctuelles de ce livreur (' + allAdj.length + ')</h3>' +
        '<div class="table-wrap"><table><thead><tr><th>Période</th><th class="num">Montant</th><th>Motif</th><th></th></tr></thead><tbody id="adjHistBody"></tbody></table></div>' +
        '</div>';

      panel.querySelector("#addPrimeForm").addEventListener("submit", function (e) {
        e.preventDefault();
        var fd = new FormData(e.target);
        var montant = Number(fd.get("montant"));
        if (!montant) { LM.toast("Merci de renseigner un montant non nul.", "danger"); return; }
        DB.add("primesAjustements", {
          livreurId: record.livreurId,
          periodeDebut: record.date, periodeFin: record.date,
          montant: montant, motif: (fd.get("motif") || "").toString().trim()
        });
        DB.logHistorique("Primes", "ajout", "Ajout prime ponctuelle : " + nomLivreur + " (" + DB.fmtDate(record.date) + ") : " + (montant > 0 ? "+" : "") + DB.fmtEUR(montant));
        LM.toast("Prime ponctuelle ajoutée.", "success");
        if (typeof onChange === "function") onChange();
        renderActivePanel();
      });

      var histBody = panel.querySelector("#adjHistBody");
      if (!allAdj.length) {
        histBody.innerHTML = '<tr class="empty-row"><td colspan="4">Aucun ajustement manuel pour ce livreur.</td></tr>';
      } else {
        histBody.innerHTML = allAdj.map(function (a) {
          var periodeStr = a.periodeDebut === a.periodeFin ? DB.fmtDate(a.periodeDebut) : (DB.fmtDate(a.periodeDebut) + " → " + DB.fmtDate(a.periodeFin));
          return '<tr>' +
            '<td class="text-sm">' + periodeStr + '</td>' +
            '<td class="num">' + (a.montant > 0 ? "+" : "") + DB.fmtEUR(a.montant) + '</td>' +
            '<td class="text-sm">' + (a.motif ? LM.escapeHtml(a.motif) : '<span class="text-faint">—</span>') + '</td>' +
            '<td class="actions"><button class="btn btn-ghost btn-sm btn-icon" data-deladj="' + a.id + '" title="Supprimer">' + LM.icon("trash") + '</button></td>' +
          '</tr>';
        }).join("");
        histBody.querySelectorAll("[data-deladj]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var id = btn.getAttribute("data-deladj");
            LM.confirmDialog("Supprimer cet ajustement de prime ?", function () {
              DB.remove("primesAjustements", id);
              DB.logHistorique("Primes", "suppression", "Suppression prime ponctuelle : " + nomLivreur + " (" + DB.fmtDate(record.date) + ")");
              LM.toast("Ajustement supprimé.", "success");
              if (typeof onChange === "function") onChange();
              renderActivePanel();
            });
          });
        });
      }
    }

    // ---------------- Onglet Récapitulatif du jour ----------------
    function renderRecapTab(panel) {
      var dayRows = DB.list("livraisons").filter(function (r) { return r.date === record.date; });
      var totalLiv = sumField(dayRows, "nbLivraisons");
      var totalBacs = sumField(dayRows, "nbBacs");
      var totalKm = sumField(dayRows, "km");
      var totalInc = sumField(dayRows, "incidents");

      var byEnt = {};
      dayRows.forEach(function (r) {
        var k = entrepotKey(r);
        if (!byEnt[k]) byEnt[k] = { label: entrepotLabel(r), liv: 0, bacs: 0, km: 0, incidents: 0, livreurs: {} };
        byEnt[k].liv += Number(r.nbLivraisons) || 0;
        byEnt[k].bacs += Number(r.nbBacs) || 0;
        byEnt[k].km += Number(r.km) || 0;
        byEnt[k].incidents += Number(r.incidents) || 0;
        byEnt[k].livreurs[livreurKey(r)] = true;
      });
      var entList = Object.keys(byEnt).map(function (k) { return byEnt[k]; }).sort(function (a, b) { return b.liv - a.liv; });

      var primeCardHtml;
      if (record.livreurId) {
        var liv = DB.get("livreurs", record.livreurId);
        var day = DB.computePrimePeriode(record.livreurId, record.date, record.date);
        primeCardHtml =
          '<div class="card" style="background:var(--color-surface-alt);margin-bottom:18px;">' +
            '<h3 style="margin-top:0;">Prime possible — ' + LM.escapeHtml(liv ? DB.livreurNomComplet(liv) : record.livreurNom) + '</h3>' +
            '<div class="grid grid-3">' +
              miniStat("Bacs livrés (ce livreur)", DB.fmtNum(day.bacs)) +
              miniStat("Palier atteint", day.tierLabel !== "Aucun" ? day.tierLabel.replace(/\s*\(\d+j\)/, "") : "Aucun") +
              miniStat("Prime du jour (barème + ajustements)", DB.fmtEUR(day.total)) +
            '</div>' +
          '</div>';
      } else {
        primeCardHtml = '<p class="text-sm text-faint" style="margin-bottom:18px;">Aucun livreur rattaché à cette entrée : pas de calcul de prime possible.</p>';
      }

      panel.innerHTML =
        '<div style="margin-top:14px;">' +
        '<h3>Activité tous entrepôts confondus — ' + DB.fmtDate(record.date) + '</h3>' +
        '<div class="grid grid-4" style="margin-bottom:18px;">' +
          kpi("truck", "Livraisons", DB.fmtNum(totalLiv)) +
          kpi("box", "Bacs livrés", DB.fmtNum(totalBacs)) +
          kpi("zones", "Kilomètres", DB.fmtNum(Math.round(totalKm))) +
          kpi("alert", "Incidents", DB.fmtNum(totalInc)) +
        '</div>' +
        primeCardHtml +
        '<h3>Détail par entrepôt</h3>' +
        '<div class="table-wrap"><table><thead><tr><th>Entrepôt</th><th class="num">Livreurs actifs</th><th class="num">Livraisons</th><th class="num">Bacs</th><th class="num">Km</th><th class="num">Incidents</th></tr></thead><tbody>' +
          (entList.length ? entList.map(function (e) {
            return '<tr><td>' + LM.escapeHtml(e.label) + '</td><td class="num">' + Object.keys(e.livreurs).length + '</td><td class="num">' + DB.fmtNum(e.liv) + '</td><td class="num">' + DB.fmtNum(e.bacs) + '</td><td class="num">' + DB.fmtNum(e.km) + '</td><td class="num">' + DB.fmtNum(e.incidents) + '</td></tr>';
          }).join("") : '<tr class="empty-row"><td colspan="6">Aucune donnée pour cette journée.</td></tr>') +
        '</tbody></table></div>' +
        '</div>';
    }
  }

  // Exposé pour être réutilisé par d'autres pages (ex : Performance livreurs) sans dépendre
  // du render() propre à cette page. Cette IIFE n'a pas de paramètre "global" (contrairement
  // à db.js/nav.js/etc.) : on attache donc directement sur window.
  window.LMApp = window.LMApp || {};
  window.LMApp.openLivraisonDetail = openLivraisonDetailModal;
})();


/* ==== js/zones.js ==== */
/*! zones.js - Carte des zones géographiques (positionnement des entrepôts + rayons de couverture) */
(function () {
  "use strict";

  // Silhouette schématique de la France (coordonnées 0-100, calquées approximativement
  // sur une projection longitude/latitude — carte stylisée, pas un fond cartographique réel).
  var FRANCE_PATH = "M 56.2 0.6 L 75.4 8.9 L 98 23.3 L 88.5 52.2 L 96.2 77.8 L 94.6 81.1 L 80 85.6 " +
    "L 60.8 92.2 L 42.3 92.2 L 26.9 84.4 L 29.2 71.1 L 30 60 L 29.2 53.3 L 21.5 42.2 L 3.8 28.9 " +
    "L 23.1 26.7 L 26.2 15.6 L 50.8 4.4 Z";

  var KM_PER_UNIT = 10; // échelle approximative de la carte stylisée (100 unités ≈ largeur de la France)

  App.registerPage("zones", { title: "Zones géographiques", subtitle: "Positionnement des entrepôts et rayons de couverture", render: render });

  function render(content) {
    var entrepots = DB.list("entrepots");

    content.innerHTML =
      '<div class="grid" style="grid-template-columns: 1.3fr 1fr; gap:20px; align-items:start;">' +
        '<div class="card">' +
          '<div class="card-header"><div><h2>Carte des zones de couverture</h2><p>Carte de France schématique — glissez-déposez un entrepôt pour ajuster sa position.</p></div></div>' +
          '<div id="mapWrap" style="position:relative;"></div>' +
        '</div>' +
        '<div>' +
          '<div class="card" id="overlapCard"></div>' +
          '<div class="card"><h2>Entrepôts &amp; rayons</h2><p class="text-sm">Ajustez le rayon de couverture (km) et la liste des villes / codes postaux desservis.</p><div id="entList"></div></div>' +
        '</div>' +
      '</div>';

    if (!entrepots.length) {
      document.getElementById("mapWrap").innerHTML = '<div class="empty-state">' + LM.icon("empty") + '<h3>Aucun entrepôt</h3><p>Ajoutez un entrepôt depuis la page Entrepôts pour le voir apparaître ici.</p></div>';
      document.getElementById("overlapCard").innerHTML = "";
      document.getElementById("entList").innerHTML = "";
      return;
    }

    renderMap();
    renderOverlapCard();
    renderEntList();

    function renderMap() {
      var mapWrap = document.getElementById("mapWrap");
      mapWrap.innerHTML = "";
      var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 100 100");
      svg.setAttribute("width", "100%");
      svg.style.background = "#eef2fb";
      svg.style.borderRadius = "12px";
      svg.style.touchAction = "none";
      svg.style.userSelect = "none";
      mapWrap.appendChild(svg);

      var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", FRANCE_PATH);
      path.setAttribute("fill", "#dbe4f7");
      path.setAttribute("stroke", "#a9bce3");
      path.setAttribute("stroke-width", "0.6");
      path.setAttribute("stroke-linejoin", "round");
      svg.appendChild(path);

      var entrepots = DB.list("entrepots");
      entrepots.forEach(function (e, i) {
        var color = LMCharts.seriesColor(i);
        var rUnits = (Number(e.rayonKm) || 0) / KM_PER_UNIT;

        var circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        circle.setAttribute("cx", e.x); circle.setAttribute("cy", e.y);
        circle.setAttribute("r", rUnits);
        circle.setAttribute("fill", color); circle.setAttribute("opacity", "0.14");
        circle.setAttribute("stroke", color); circle.setAttribute("stroke-width", "0.4"); circle.setAttribute("stroke-dasharray", "1.2 0.8");
        svg.appendChild(circle);
      });

      entrepots.forEach(function (e, i) {
        var color = LMCharts.seriesColor(i);
        var g = document.createElementNS("http://www.w3.org/2000/svg", "g");
        g.style.cursor = "grab";

        var marker = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        marker.setAttribute("cx", e.x); marker.setAttribute("cy", e.y);
        marker.setAttribute("r", 2.4);
        marker.setAttribute("fill", color);
        marker.setAttribute("stroke", "#fff"); marker.setAttribute("stroke-width", "0.6");
        g.appendChild(marker);

        var label = document.createElementNS("http://www.w3.org/2000/svg", "text");
        label.setAttribute("x", e.x); label.setAttribute("y", e.y - 3.2);
        label.setAttribute("text-anchor", "middle");
        label.setAttribute("font-size", "3.1");
        label.setAttribute("fill", "#1c2333");
        label.setAttribute("font-weight", "700");
        label.style.paintOrder = "stroke";
        label.style.stroke = "#eef2fb";
        label.style.strokeWidth = "2.4px";
        label.textContent = e.nom.replace(/^Entrepôt\s+/, "");
        g.appendChild(label);

        svg.appendChild(g);

        var dragging = false;
        g.addEventListener("pointerdown", function (evt) {
          dragging = true;
          g.style.cursor = "grabbing";
          g.setPointerCapture(evt.pointerId);
        });
        g.addEventListener("pointermove", function (evt) {
          if (!dragging) return;
          var rect = svg.getBoundingClientRect();
          var x = ((evt.clientX - rect.left) / rect.width) * 100;
          var y = ((evt.clientY - rect.top) / rect.height) * 100;
          x = Math.max(0, Math.min(100, x));
          y = Math.max(0, Math.min(100, y));
          marker.setAttribute("cx", x); marker.setAttribute("cy", y);
          label.setAttribute("x", x); label.setAttribute("y", y - 3.2);
          e._pendingX = x; e._pendingY = y;
        });
        function endDrag(evt) {
          if (!dragging) return;
          dragging = false;
          g.style.cursor = "grab";
          if (e._pendingX !== undefined) {
            DB.update("entrepots", e.id, { x: e._pendingX, y: e._pendingY });
            LM.toast("Position de " + e.nom + " mise à jour.", "success");
            render(content);
          }
        }
        g.addEventListener("pointerup", endDrag);
        g.addEventListener("pointercancel", endDrag);
      });
    }

    function renderOverlapCard() {
      var ents = DB.list("entrepots");
      var overlaps = [];
      for (var i = 0; i < ents.length; i++) {
        for (var j = i + 1; j < ents.length; j++) {
          var a = ents[i], b = ents[j];
          var distUnits = Math.hypot(a.x - b.x, a.y - b.y);
          var distKm = distUnits * KM_PER_UNIT;
          var combined = (Number(a.rayonKm) || 0) + (Number(b.rayonKm) || 0);
          if (combined > 0 && distKm < combined) {
            overlaps.push({ a: a, b: b, distKm: distKm, combined: combined });
          }
        }
      }
      var card = document.getElementById("overlapCard");
      if (!overlaps.length) {
        card.innerHTML = '<h2>Chevauchements de zones</h2><p class="text-sm">Aucun chevauchement détecté entre les rayons de couverture des entrepôts (estimation).</p>';
      } else {
        card.innerHTML = '<h2>Chevauchements de zones</h2><p class="text-sm">Ces entrepôts ont des rayons de couverture qui se recoupent (distance estimée &lt; somme des rayons).</p>' +
          overlaps.map(function (o) {
            return '<div class="flex-between" style="padding:8px 0;border-bottom:1px solid var(--color-border);">' +
              '<span class="text-sm"><strong>' + LM.escapeHtml(o.a.nom) + '</strong> ↔ <strong>' + LM.escapeHtml(o.b.nom) + '</strong></span>' +
              '<span class="badge badge-warning">~' + Math.round(o.distKm) + ' km / ' + o.combined + ' km</span>' +
            '</div>';
          }).join("");
      }
    }

    function renderEntList() {
      var ents = DB.list("entrepots");
      var wrap = document.getElementById("entList");
      wrap.innerHTML = ents.map(function (e, i) {
        var color = LMCharts.seriesColor(i);
        var nbLivreurs = DB.list("livreurs").filter(function (l) { return DB.livreurAEntrepot(l, e.id); }).length;
        var nbVehicules = DB.list("vehicules").filter(function (v) { return v.entrepotId === e.id; }).length;
        return '<div style="border:1px solid var(--color-border);border-radius:10px;padding:14px;margin-bottom:12px;">' +
          '<div class="flex-between" style="margin-bottom:8px;">' +
            '<div class="flex gap-8" style="align-items:center;"><span style="width:10px;height:10px;border-radius:50%;background:' + color + ';display:inline-block;"></span><strong>' + LM.escapeHtml(e.nom) + '</strong></div>' +
            '<span class="text-faint text-sm">' + nbLivreurs + ' livreur(s) · ' + nbVehicules + ' véhicule(s)</span>' +
          '</div>' +
          '<div class="form-row">' +
            '<div class="field mb-0"><label>Rayon de couverture (km)</label><input type="number" min="0" data-rayon="' + e.id + '" value="' + (e.rayonKm || 0) + '" /></div>' +
          '</div>' +
          '<div class="field mb-0" style="margin-top:10px;"><label>Villes / codes postaux couverts</label>' +
            '<textarea data-zones="' + e.id + '" placeholder="ex : Paris 75, Saint-Denis 93200, Aubervilliers 93300…">' + LM.escapeHtml(e.zonesTexte || "") + '</textarea></div>' +
          '<button class="btn btn-secondary btn-sm mt-16" data-save="' + e.id + '">Enregistrer</button>' +
        '</div>';
      }).join("");

      wrap.querySelectorAll("[data-save]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var id = btn.getAttribute("data-save");
          var rayon = Number(wrap.querySelector('[data-rayon="' + id + '"]').value) || 0;
          var zonesTexte = wrap.querySelector('[data-zones="' + id + '"]').value;
          DB.update("entrepots", id, { rayonKm: rayon, zonesTexte: zonesTexte });
          LM.toast("Zone mise à jour.", "success");
          renderMap();
          renderOverlapCard();
        });
      });
    }
  }
})();


/* ==== js/primes.js ==== */
/*! primes.js - Barème de primes par paliers + ajustements manuels par livreur */
(function () {
  "use strict";

  var period = { preset: "mois_courant", start: null, end: null };

  applyPreset("mois_courant");
  App.registerPage("primes", { title: "Primes", subtitle: "Barème par paliers et ajustements manuels", render: render });

  function applyPreset(preset) {
    var end = new Date(); var start = new Date();
    if (preset === "mois_courant") { start = new Date(end.getFullYear(), end.getMonth(), 1); }
    else if (preset === "mois_dernier") { start = new Date(end.getFullYear(), end.getMonth() - 1, 1); end = new Date(end.getFullYear(), end.getMonth(), 0); }
    else if (preset === "30j") { start.setDate(end.getDate() - 29); }
    else if (preset === "90j") { start.setDate(end.getDate() - 89); }
    period.preset = preset;
    period.start = start.toISOString().slice(0, 10);
    period.end = end.toISOString().slice(0, 10);
  }

  function render(content) {
    content.innerHTML =
      '<div class="card">' +
        '<div class="card-header"><div><h2>Période de calcul</h2><p>Les primes sont calculées jour par jour : pour chaque jour travaillé, le nombre de bacs livrés par le livreur ce jour-là détermine le palier atteint, et les montants sont additionnés sur toute la période.</p></div></div>' +
        '<div class="flex gap-8" style="flex-wrap:wrap;margin-bottom:14px;" id="presetRow"></div>' +
        '<div class="form-row" id="customRow" style="' + (period.preset === "custom" ? "" : "display:none;") + '">' +
          '<div class="field"><label>Du</label><input type="date" id="customStart" value="' + period.start + '" /></div>' +
          '<div class="field"><label>Au</label><input type="date" id="customEnd" value="' + period.end + '" /></div>' +
          '<div class="field" style="align-self:flex-end;"><button class="btn btn-secondary" id="applyCustom">Appliquer</button></div>' +
        '</div>' +
      '</div>' +
      '<div class="grid grid-4" id="kpiRow" style="margin-bottom:22px;"></div>' +
      '<div class="card">' +
        '<div class="card-header"><div><h2>Barème par paliers</h2><p>Chaque jour travaillé, le palier le plus élevé atteint ce jour-là détermine le montant ajouté ce jour-là (paliers non cumulables entre eux sur une même journée).</p></div>' +
        '<div class="flex gap-8"><button class="btn btn-secondary" id="btnSimulate">' + LM.icon("trend") + ' Simuler un autre barème</button>' +
        '<button class="btn btn-primary" id="btnAddTier">' + LM.icon("plus") + ' Ajouter un palier</button></div></div>' +
        '<div class="table-wrap"><table><thead><tr><th>Libellé</th><th class="num">Seuil (bacs / jour)</th><th class="num">Montant</th><th></th></tr></thead><tbody id="tiersBody"></tbody></table></div>' +
      '</div>' +
      '<div class="card">' +
        '<div class="card-header"><div><h2>Primes par livreur</h2><p>Calcul automatique (somme des paliers atteints jour par jour) + ajustement manuel possible (bonus ou malus).</p></div>' +
          '<button class="btn btn-secondary" id="btnExportPrimesXlsx">' + LM.icon("download") + ' Exporter en Excel</button></div>' +
        '<div class="table-wrap"><table><thead><tr>' +
          '<th>Livreur</th><th>Entrepôt</th><th class="num">Jours travaillés</th><th class="num">Bacs livrés</th><th class="num">Moyenne bacs/jour</th><th>Paliers atteints</th><th class="num">Prime barème</th><th class="num">Ajustement</th><th class="num">Total</th><th></th>' +
        '</tr></thead><tbody id="primesBody"></tbody></table></div>' +
      '</div>';

    renderPresetRow();
    renderTiers();
    renderPrimesTable();
    document.getElementById("btnSimulate").addEventListener("click", openSimulation);
    document.getElementById("btnExportPrimesXlsx").addEventListener("click", function () {
      var rows = computeAll();
      var data = [["Livreur", "Entrepôt", "Jours travaillés", "Bacs livrés", "Moyenne bacs/jour", "Paliers atteints", "Prime barème (€)", "Ajustements (€)", "Total (€)"]];
      rows.forEach(function (r) {
        var ent = r.entrepotId ? DB.get("entrepots", r.entrepotId) : null;
        data.push([r.nom, ent ? ent.nom : "", r.nbJours, r.bacs, Math.round(r.moyenneJour * 10) / 10, r.tierLabel, r.bareme, r.ajustement, r.total]);
      });
      var bareme = [["Palier", "Seuil (bacs / jour)", "Montant (€)"]];
      DB.list("primesTiers").slice().sort(function (a, b) { return a.seuilBacsJour - b.seuilBacsJour; }).forEach(function (t) { bareme.push([t.label, t.seuilBacsJour, t.montant]); });
      XLSXLite.downloadWorkbook("primes_" + period.start + "_" + period.end + ".xlsx", [
        { name: "Primes", rows: data, widths: [26, 22, 16, 12, 18, 34, 16, 16, 12] },
        { name: "Barème", rows: bareme, widths: [20, 20, 14] }
      ]);
      LM.toast("Export Excel téléchargé.", "success");
    });

    // ------------------------------------------------------------------
    // Simulation : on modifie une copie du barème et on compare, sur la période affichée, ce que
    // coûteraient les primes (barème seul, hors ajustements) avec le barème en vigueur. Rien
    // n'est enregistré tant qu'on ne clique pas sur « Appliquer ce barème ».
    // ------------------------------------------------------------------
    function openSimulation() {
      var sim = DB.list("primesTiers").slice().sort(function (a, b) { return a.seuilBacsJour - b.seuilBacsJour; })
        .map(function (t) { return { label: t.label, seuilBacsJour: t.seuilBacsJour, montant: t.montant }; });
      var baseRows = computeAll();
      var modalRef = null;

      function simTiers() {
        return sim.filter(function (t) { return t.seuilBacsJour !== "" && !isNaN(Number(t.seuilBacsJour)); }).map(function (t, i) {
          return { label: (t.label || "").toString().trim() || ("Palier " + (i + 1)), seuilBacsJour: Number(t.seuilBacsJour) || 0, montant: Number(t.montant) || 0 };
        });
      }
      function resultHtml() {
        var simRows = computeAll(simTiers());
        var byKey = {}; simRows.forEach(function (r) { byKey[r.key] = r; });
        var totBase = baseRows.reduce(function (a, r) { return a + r.bareme; }, 0);
        var totSim = simRows.reduce(function (a, r) { return a + r.bareme; }, 0);
        var diff = totSim - totBase;
        var pct = totBase ? Math.round((diff / totBase) * 100) : null;
        var nbBase = baseRows.filter(function (r) { return r.bareme > 0; }).length, nbSim = simRows.filter(function (r) { return r.bareme > 0; }).length;
        function sgn(n) { return (n > 0 ? "+" : "") + DB.fmtEUR(n); }
        return '<div class="grid grid-4" style="margin-bottom:14px;">' +
            kpi("euro", "Barème actuel", DB.fmtEUR(totBase)) +
            kpi("euro", "Barème simulé", DB.fmtEUR(totSim)) +
            kpi("trend", "Écart", '<span class="' + (diff > 0 ? "sim-up" : (diff < 0 ? "sim-down" : "")) + '">' + sgn(diff) + (pct !== null ? " (" + (pct > 0 ? "+" : "") + pct + " %)" : "") + '</span>') +
            kpi("livreur", "Livreurs primés", nbBase + " → " + nbSim) +
          '</div>' +
          '<div class="table-wrap" style="max-height:260px;overflow:auto;"><table><thead><tr><th>Livreur</th><th class="num">Prime actuelle</th><th class="num">Prime simulée</th><th class="num">Écart</th></tr></thead><tbody>' +
          baseRows.map(function (r) {
            var sr = byKey[r.key] || { bareme: 0 };
            var d = sr.bareme - r.bareme;
            return '<tr><td>' + LM.escapeHtml(r.nom) + '</td><td class="num">' + DB.fmtEUR(r.bareme) + '</td><td class="num">' + DB.fmtEUR(sr.bareme) + '</td><td class="num ' + (d > 0 ? "sim-up" : (d < 0 ? "sim-down" : "text-faint")) + '">' + (d ? sgn(d) : "—") + '</td></tr>';
          }).join("") + '</tbody></table></div>';
      }
      function tiersEditHtml() {
        return sim.map(function (t, i) {
          return '<div class="sim-tier-row"><input type="text" data-sf="label" data-si="' + i + '" value="' + LM.escapeHtml(t.label || "") + '" placeholder="Libellé" />' +
            '<input type="number" min="0" data-sf="seuilBacsJour" data-si="' + i + '" value="' + LM.escapeHtml(t.seuilBacsJour) + '" placeholder="Seuil bacs/jour" />' +
            '<input type="number" min="0" step="any" data-sf="montant" data-si="' + i + '" value="' + LM.escapeHtml(t.montant) + '" placeholder="Montant €" />' +
            '<button type="button" class="btn btn-ghost btn-sm btn-icon" data-sdel="' + i + '" title="Retirer">' + LM.icon("trash") + '</button></div>';
        }).join("");
      }

      LM.openModal({
        title: "Simulation du barème de primes",
        wide: true,
        bodyHtml:
          '<p class="text-sm text-faint" style="margin-top:0;">Période : ' + DB.fmtDate(period.start) + ' → ' + DB.fmtDate(period.end) + ' (barème seul, hors ajustements manuels). Modifiez les paliers ci-dessous : le résultat se met à jour tout de suite, sans rien enregistrer.</p>' +
          '<div class="sim-tier-head"><span>Libellé</span><span>Seuil (bacs / jour)</span><span>Montant (€)</span><span></span></div>' +
          '<div id="simTiers">' + tiersEditHtml() + '</div>' +
          '<button type="button" class="btn btn-secondary btn-sm" id="simAdd" style="margin:6px 0 16px;">' + LM.icon("plus") + ' Ajouter un palier</button>' +
          '<div id="simResult">' + resultHtml() + '</div>',
        footerHtml: '<button class="btn btn-secondary" id="simClose">Fermer</button><button class="btn btn-primary" id="simApply">Appliquer ce barème</button>',
        onMount: function (m) {
          modalRef = m;
          function refresh() { m.querySelector("#simResult").innerHTML = resultHtml(); }
          function bindEdit() {
            m.querySelectorAll("[data-sf]").forEach(function (inp) {
              inp.addEventListener("input", function () { sim[Number(inp.getAttribute("data-si"))][inp.getAttribute("data-sf")] = inp.value; refresh(); });
            });
            m.querySelectorAll("[data-sdel]").forEach(function (b) {
              b.addEventListener("click", function () { sim.splice(Number(b.getAttribute("data-sdel")), 1); m.querySelector("#simTiers").innerHTML = tiersEditHtml(); bindEdit(); refresh(); });
            });
          }
          bindEdit();
          m.querySelector("#simAdd").addEventListener("click", function () {
            sim.push({ label: "", seuilBacsJour: "", montant: "" });
            m.querySelector("#simTiers").innerHTML = tiersEditHtml(); bindEdit();
          });
          m.querySelector("#simClose").addEventListener("click", LM.closeModal);
          var apply = m.querySelector("#simApply");
          apply.addEventListener("click", function () {
            if (!apply.getAttribute("data-confirm")) {
              apply.setAttribute("data-confirm", "1"); apply.textContent = "Confirmer : remplacer le barème actuel ?"; apply.classList.remove("btn-primary"); apply.classList.add("btn-danger");
              return;
            }
            var newTiers = simTiers();
            DB.list("primesTiers").slice().forEach(function (t) { DB.remove("primesTiers", t.id); });
            newTiers.forEach(function (t) { DB.add("primesTiers", { label: t.label.trim(), seuilBacsJour: t.seuilBacsJour, montant: t.montant }); });
            DB.logHistorique("Primes", "modification", "Barème de primes remplacé via la simulation (" + newTiers.length + " palier(s))");
            LM.toast("Nouveau barème appliqué.", "success");
            LM.closeModal();
            renderTiers(); renderKpis(); renderPrimesTable();
          });
        }
      });
    }

    function renderPresetRow() {
      var presets = [
        { key: "mois_courant", label: "Mois en cours" },
        { key: "mois_dernier", label: "Mois dernier" },
        { key: "30j", label: "30 derniers jours" },
        { key: "90j", label: "90 derniers jours" },
        { key: "custom", label: "Période personnalisée" }
      ];
      var row = document.getElementById("presetRow");
      row.innerHTML = presets.map(function (p) {
        return '<button class="btn btn-sm ' + (period.preset === p.key ? "btn-primary" : "btn-secondary") + '" data-preset="' + p.key + '">' + p.label + '</button>';
      }).join("");
      row.querySelectorAll("[data-preset]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var key = btn.getAttribute("data-preset");
          if (key === "custom") { period.preset = "custom"; document.getElementById("customRow").style.display = ""; renderPresetRow(); return; }
          applyPreset(key);
          renderPresetRow();
          renderKpis();
          renderPrimesTable();
        });
      });
      var applyCustomBtn = document.getElementById("applyCustom");
      if (applyCustomBtn) {
        applyCustomBtn.addEventListener("click", function () {
          var s = document.getElementById("customStart").value, e = document.getElementById("customEnd").value;
          if (!s || !e || s > e) { LM.toast("Plage de dates invalide.", "danger"); return; }
          period.preset = "custom"; period.start = s; period.end = e;
          renderKpis(); renderPrimesTable();
        });
      }
      renderKpis();
    }

    // La prime n'est pas calculée sur une moyenne quotidienne sur l'ensemble de la période :
    // chaque jour travaillé est évalué indépendamment. Pour un livreur donné, on additionne
    // d'abord tous les bacs livrés CE JOUR-LÀ (il peut y avoir plusieurs lignes le même jour,
    // ex : plusieurs entrepôts), on détermine le palier le plus élevé atteint par ce total
    // journalier, puis on ajoute le montant de ce palier à la prime. La prime de la période est
    // la somme de ces montants journaliers sur tous les jours travaillés.
    function computeAll(tiersOverride) {
      var tiers = (tiersOverride || DB.list("primesTiers")).slice().sort(function (a, b) { return a.seuilBacsJour - b.seuilBacsJour; });
      var livraisons = DB.list("livraisons").filter(function (r) { return r.date >= period.start && r.date <= period.end; });
      var byLivreur = {};
      livraisons.forEach(function (r) {
        var key = r.livreurId || (r.livreurNom ? "n:" + DB.normalizeStr(r.livreurNom) : null);
        if (!key) return;
        if (!byLivreur[key]) byLivreur[key] = { livreurId: r.livreurId || null, nom: r.livreurNom || DB.livreurNom(r.livreurId) || "Inconnu", entrepotId: r.entrepotId, jours: {} };
        // Bacs livrés ce jour-là, cumulés si plusieurs lignes tombent sur la même date.
        byLivreur[key].jours[r.date] = (byLivreur[key].jours[r.date] || 0) + (Number(r.nbBacs) || 0);
      });
      // s'assure que tous les livreurs actifs apparaissent même à 0 bac
      DB.list("livreurs").forEach(function (l) {
        if (!byLivreur[l.id]) byLivreur[l.id] = { livreurId: l.id, nom: DB.livreurNomComplet(l), entrepotId: (l.entrepotIds || [])[0] || null, jours: {} };
      });

      var ajustementsAll = DB.list("primesAjustements");

      return Object.keys(byLivreur).map(function (key) {
        var row = byLivreur[key];
        var dates = Object.keys(row.jours);
        var nbJours = dates.length;
        var totalBacs = dates.reduce(function (a, d) { return a + row.jours[d]; }, 0);
        var moyenneJour = nbJours ? totalBacs / nbJours : 0;

        // Palier atteint (et montant ajouté) pour chaque jour travaillé, puis somme sur la période.
        var baremeMontant = 0;
        var tierCounts = {}; // libellé de palier -> nombre de jours où ce palier a été atteint
        dates.forEach(function (d) {
          var bacsJour = row.jours[d];
          var tierReached = null;
          tiers.forEach(function (t) { if (bacsJour >= t.seuilBacsJour) tierReached = t; });
          if (tierReached) {
            baremeMontant += tierReached.montant;
            tierCounts[tierReached.label] = (tierCounts[tierReached.label] || 0) + 1;
          }
        });
        var tierLabel = tiers.filter(function (t) { return tierCounts[t.label]; })
          .map(function (t) { return t.label + " (" + tierCounts[t.label] + "j)"; })
          .join(", ") || "Aucun";

        // Ajustements manuels : on additionne TOUS ceux dont la période est entièrement contenue
        // dans la période affichée (cela inclut les primes ponctuelles ajoutées pour une journée
        // précise depuis le journal, en plus de l'éventuel ajustement propre à cette période exacte
        // saisi via le bouton "Ajuster" ci-dessous). On retient à part l'ajustement correspondant
        // EXACTEMENT à la période affichée : c'est celui-là (et lui seul) que le bouton "Ajuster"
        // permet de créer/modifier, pour ne pas mélanger les deux mécanismes.
        var containedAdjs = row.livreurId ? ajustementsAll.filter(function (a) {
          return a.livreurId === row.livreurId && a.periodeDebut >= period.start && a.periodeFin <= period.end;
        }) : [];
        var ajustementMontant = containedAdjs.reduce(function (s, a) { return s + (Number(a.montant) || 0); }, 0);
        var exactAdj = row.livreurId ? ajustementsAll.find(function (a) {
          return a.livreurId === row.livreurId && a.periodeDebut === period.start && a.periodeFin === period.end;
        }) : null;
        return {
          key: key, livreurId: row.livreurId, nom: row.nom, entrepotId: row.entrepotId,
          bacs: totalBacs, nbJours: nbJours, moyenneJour: moyenneJour,
          tierLabel: tierLabel, tierCounts: tierCounts,
          bareme: baremeMontant, ajustement: ajustementMontant,
          exactAdjustment: exactAdj ? Number(exactAdj.montant) || 0 : 0, exactMotif: exactAdj ? exactAdj.motif : "",
          total: baremeMontant + ajustementMontant
        };
      }).sort(function (a, b) { return b.total - a.total; });
    }

    function renderKpis() {
      var rows = computeAll();
      var totalPrimes = rows.reduce(function (a, r) { return a + r.total; }, 0);
      var nbPrimes = rows.filter(function (r) { return r.total > 0; }).length;
      var moyenne = nbPrimes ? totalPrimes / nbPrimes : 0;
      var nbPalierMax = 0;
      var tiers = DB.list("primesTiers");
      if (tiers.length) {
        var maxTier = tiers.reduce(function (a, b) { return a.seuilBacsJour > b.seuilBacsJour ? a : b; });
        // Compte les livreurs ayant atteint le palier le plus haut au moins un jour sur la période.
        nbPalierMax = rows.filter(function (r) { return r.tierCounts && r.tierCounts[maxTier.label]; }).length;
      }
      document.getElementById("kpiRow").innerHTML =
        kpi("euro", "Total des primes", DB.fmtEUR(totalPrimes)) +
        kpi("livreur", "Livreurs primés", DB.fmtNum(nbPrimes)) +
        kpi("euro", "Prime moyenne", DB.fmtEUR(moyenne)) +
        kpi("primes", "Livreurs ayant atteint le palier max (≥1j)", DB.fmtNum(nbPalierMax));
    }

    function renderTiers() {
      var tiers = DB.list("primesTiers").slice().sort(function (a, b) { return a.seuilBacsJour - b.seuilBacsJour; });
      var tbody = document.getElementById("tiersBody");
      document.getElementById("btnAddTier").onclick = function () { openTierForm(null); };
      if (!tiers.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="4">Aucun palier configuré. Toutes les primes automatiques seront nulles.</td></tr>'; return; }
      tbody.innerHTML = tiers.map(function (t) {
        return '<tr><td>' + LM.escapeHtml(t.label || "—") + '</td><td class="num">≥ ' + DB.fmtNum(t.seuilBacsJour) + ' bacs/jour</td><td class="num">' + DB.fmtEUR(t.montant) + '</td>' +
          '<td class="actions"><button class="btn btn-ghost btn-sm btn-icon" data-edit="' + t.id + '">' + LM.icon("edit") + '</button>' +
          '<button class="btn btn-ghost btn-sm btn-icon" data-del="' + t.id + '">' + LM.icon("trash") + '</button></td></tr>';
      }).join("");
      tbody.querySelectorAll("[data-edit]").forEach(function (btn) { btn.addEventListener("click", function () { openTierForm(DB.get("primesTiers", btn.getAttribute("data-edit"))); }); });
      tbody.querySelectorAll("[data-del]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var id = btn.getAttribute("data-del");
          LM.confirmDialog("Supprimer ce palier ?", function () {
            DB.remove("primesTiers", id);
            LM.toast("Palier supprimé.", "success");
            renderTiers(); renderKpis(); renderPrimesTable();
          });
        });
      });
    }

    function openTierForm(existing) {
      var isEdit = !!existing;
      var t = existing || { label: "", seuilBacsJour: "", montant: "" };
      LM.openModal({
        title: isEdit ? "Modifier le palier" : "Ajouter un palier",
        bodyHtml:
          '<form id="tierForm">' +
            field("Libellé", "label", t.label, "text", false, "ex : Palier 1") +
            field("Seuil (nombre de bacs livrés en une journée) *", "seuilBacsJour", t.seuilBacsJour, "number", true, "Ce seuil est comparé indépendamment au total de bacs livrés par le livreur CHAQUE jour travaillé (et non à une moyenne sur la période) : le palier le plus élevé atteint ce jour-là détermine le montant ajouté pour ce jour.") +
            field("Montant de la prime (€) *", "montant", t.montant, "number", true) +
          '</form>',
        footerHtml: '<button class="btn btn-secondary" id="cancelBtn">Annuler</button><button class="btn btn-primary" id="saveBtn">' + (isEdit ? "Enregistrer" : "Ajouter") + '</button>',
        onMount: function (modal) {
          modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
          modal.querySelector("#saveBtn").addEventListener("click", function () {
            var fd = new FormData(modal.querySelector("#tierForm"));
            var seuil = Number(fd.get("seuilBacsJour")), montant = Number(fd.get("montant"));
            if (isNaN(seuil) || isNaN(montant)) { LM.toast("Seuil et montant sont obligatoires.", "danger"); return; }
            var payload = { label: (fd.get("label") || "").toString().trim() || ("Palier " + DB.fmtNum(seuil)), seuilBacsJour: seuil, montant: montant };
            if (isEdit) DB.update("primesTiers", t.id, payload); else DB.add("primesTiers", payload);
            LM.toast("Barème mis à jour.", "success");
            LM.closeModal();
            renderTiers(); renderKpis(); renderPrimesTable();
          });
        }
      });
    }

    function renderPrimesTable() {
      var rows = computeAll();
      var tbody = document.getElementById("primesBody");
      if (!rows.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="10">Aucune donnée sur cette période.</td></tr>'; return; }
      tbody.innerHTML = rows.map(function (r) {
        var ent = r.entrepotId ? DB.get("entrepots", r.entrepotId) : null;
        return '<tr>' +
          '<td><strong>' + LM.escapeHtml(r.nom) + '</strong></td>' +
          '<td>' + (ent ? LM.escapeHtml(ent.nom) : '<span class="text-faint">—</span>') + '</td>' +
          '<td class="num">' + DB.fmtNum(r.nbJours) + '</td>' +
          '<td class="num">' + DB.fmtNum(r.bacs) + '</td>' +
          '<td class="num">' + r.moyenneJour.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + '</td>' +
          '<td class="text-sm">' + LM.escapeHtml(r.tierLabel) + '</td>' +
          '<td class="num">' + DB.fmtEUR(r.bareme) + '</td>' +
          '<td class="num">' + (r.ajustement ? (r.ajustement > 0 ? "+" : "") + DB.fmtEUR(r.ajustement) : "—") + '</td>' +
          '<td class="num"><strong>' + DB.fmtEUR(r.total) + '</strong></td>' +
          '<td class="actions">' + (r.livreurId ? '<button class="btn btn-ghost btn-sm" data-adjust="' + r.key + '">Ajuster</button>' : '') + '</td>' +
        '</tr>';
      }).join("");

      tbody.querySelectorAll("[data-adjust]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var key = btn.getAttribute("data-adjust");
          var row = rows.find(function (r) { return r.key === key; });
          openAdjustForm(row);
        });
      });
    }

    function openAdjustForm(row) {
      var otherAdj = row.ajustement - row.exactAdjustment;
      LM.openModal({
        title: "Ajustement manuel — " + row.nom,
        bodyHtml:
          '<form id="adjForm">' +
            '<p class="text-sm">Période : ' + DB.fmtDate(period.start) + ' → ' + DB.fmtDate(period.end) + '. Prime barème actuelle : ' + DB.fmtEUR(row.bareme) + '.</p>' +
            (otherAdj ? '<p class="text-sm text-faint">Le total inclut déjà ' + (otherAdj > 0 ? "+" : "") + DB.fmtEUR(otherAdj) + ' de prime(s) ponctuelle(s) ajoutée(s) depuis le journal (voir l\'historique du livreur) — non modifiables ici.</p>' : "") +
            field("Ajustement pour cette période précise (€) — positif pour un bonus, négatif pour un malus", "montant", row.exactAdjustment || 0, "number") +
            '<div class="field"><label>Motif</label><textarea name="motif">' + LM.escapeHtml(row.exactMotif || "") + '</textarea></div>' +
          '</form>',
        footerHtml: '<button class="btn btn-secondary" id="cancelBtn">Annuler</button><button class="btn btn-primary" id="saveBtn">Enregistrer</button>',
        onMount: function (modal) {
          modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
          modal.querySelector("#saveBtn").addEventListener("click", function () {
            var fd = new FormData(modal.querySelector("#adjForm"));
            var montant = Number(fd.get("montant")) || 0;
            var motif = (fd.get("motif") || "").toString().trim();
            var existing = DB.list("primesAjustements").find(function (a) { return a.livreurId === row.livreurId && a.periodeDebut === period.start && a.periodeFin === period.end; });
            if (existing) {
              DB.update("primesAjustements", existing.id, { montant: montant, motif: motif });
            } else if (montant !== 0 || motif) {
              DB.add("primesAjustements", { livreurId: row.livreurId, periodeDebut: period.start, periodeFin: period.end, montant: montant, motif: motif });
            }
            DB.logHistorique("Primes", existing ? "modification" : "ajout", (existing ? "Modification" : "Ajout") + " ajustement de prime : " + row.nom + " (" + DB.fmtDate(period.start) + " → " + DB.fmtDate(period.end) + ") : " + (montant > 0 ? "+" : "") + DB.fmtEUR(montant));
            LM.toast("Ajustement enregistré.", "success");
            LM.closeModal();
            renderKpis(); renderPrimesTable();
          });
        }
      });
    }
  }

  function field(label, name, value, type, required, hint) {
    type = type || "text";
    return '<div class="field"><label>' + label + '</label>' +
      '<input type="' + type + '" name="' + name + '" value="' + LM.escapeHtml(value !== undefined && value !== null ? value : "") + '"' + (required ? " required" : "") + ' />' +
      (hint ? '<div class="hint">' + hint + '</div>' : '') +
      '</div>';
  }

  function kpi(iconName, label, value) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }
})();


/* ==== js/performance.js ==== */
/*! performance.js - Fiche de performance individuelle par livreur : profil, KPIs, graphiques,
 * primes, véhicule/réparations et journal des livraisons, sur une période choisie. */
(function () {
  "use strict";

  var STATUTS_LIV = {
    actif: { label: "Actif", cls: "badge-success" },
    conge: { label: "En congé", cls: "badge-info" },
    arret: { label: "Arrêt / absent", cls: "badge-warning" },
    inactif: { label: "Inactif", cls: "badge-muted" }
  };
  var VEH_STATUTS_LOCAL = {
    service: { label: "En service", cls: "badge-success" },
    maintenance: { label: "En maintenance", cls: "badge-warning" },
    hors_service: { label: "Hors service", cls: "badge-danger" }
  };
  var PRIORITE_CLS = { basse: "badge-muted", normale: "badge-info", haute: "badge-warning", urgente: "badge-danger" };
  var STATUT_TICKET_LABELS = { nouveau: "À réparer", en_cours: "En réparation", termine: "Réparé", annule: "Annulé" };

  var period = { preset: "30j", start: null, end: null };
  var selectedLivreurId = null;
  var journalPage = 1;
  var JOURNAL_PAGE_SIZE = 15;
  // Critère de classement du cadre « 5 meilleurs / 5 pires jours » : "high" = plus c'est haut, mieux c'est.
  var BW_CRITERIA = {
    commandes: { label: "Commandes", field: "cmd", best: "high" },
    bacs: { label: "Bacs", field: "bacs", best: "high" },
    retard: { label: "Taux de retard", field: "taux", best: "low" }
  };
  var bwCriterion = "commandes";

  applyPreset("30j");
  App.registerPage("performance", { title: "Performance livreurs", subtitle: "Fiche détaillée d'activité, de primes et de matériel par livreur", render: render });

  function applyPreset(preset) {
    var end = new Date();
    var start = new Date();
    if (preset === "7j") { start.setDate(end.getDate() - 6); }
    else if (preset === "30j") { start.setDate(end.getDate() - 29); }
    else if (preset === "90j") { start.setDate(end.getDate() - 89); }
    else if (preset === "mois_courant") { start = new Date(end.getFullYear(), end.getMonth(), 1); }
    else if (preset === "mois_dernier") {
      start = new Date(end.getFullYear(), end.getMonth() - 1, 1);
      end = new Date(end.getFullYear(), end.getMonth(), 0);
    }
    period.preset = preset;
    period.start = start.toISOString().slice(0, 10);
    period.end = end.toISOString().slice(0, 10);
  }

  function periodLengthDays() {
    var d1 = new Date(period.start), d2 = new Date(period.end);
    return Math.round((d2 - d1) / 86400000) + 1;
  }

  function previousPeriodRange() {
    var days = periodLengthDays();
    var start = new Date(period.start);
    var prevEnd = new Date(start); prevEnd.setDate(prevEnd.getDate() - 1);
    var prevStart = new Date(prevEnd); prevStart.setDate(prevStart.getDate() - days + 1);
    return { start: prevStart.toISOString().slice(0, 10), end: prevEnd.toISOString().slice(0, 10) };
  }

  function sumField(rows, field) { return rows.reduce(function (a, r) { return a + (Number(r[field]) || 0); }, 0); }

  // Nombre de livraisons en retard sur un ensemble d'entrées du journal, à partir des
  // signalements de la page Retards (DB.retardPourLivraison), et non plus du champ générique
  // "incidents" saisi à l'import/en manuel.
  function sumRetard(rows) {
    return rows.reduce(function (a, r) {
      var ret = DB.retardPourLivraison(r.id);
      return a + (ret ? (Number(ret.nbLivraisonsRetard) || 0) : 0);
    }, 0);
  }

  function trendHtml(current, previous) {
    if (!previous) return '<div class="kpi-trend flat">Pas de période de référence</div>';
    var diff = current - previous;
    var pct = previous !== 0 ? Math.round((diff / previous) * 100) : (current > 0 ? 100 : 0);
    var cls = diff > 0 ? "up" : diff < 0 ? "down" : "flat";
    var arrow = diff > 0 ? "▲" : diff < 0 ? "▼" : "→";
    return '<div class="kpi-trend ' + cls + '">' + arrow + ' ' + (pct >= 0 ? "+" : "") + pct + '% vs période précédente</div>';
  }

  // Classe l'ensemble des livreurs par nombre de bacs livrés sur la période (tous à 0 par défaut,
  // y compris ceux sans aucune livraison ce jour-là, pour que le rang reflète toute l'équipe).
  function computeTeamRanking(start, end) {
    var byLiv = {};
    DB.list("livreurs").forEach(function (l) { byLiv[l.id] = 0; });
    DB.list("livraisons").filter(function (r) { return r.date >= start && r.date <= end && r.livreurId; }).forEach(function (r) {
      if (byLiv[r.livreurId] !== undefined) byLiv[r.livreurId] += Number(r.nbBacs) || 0;
    });
    return Object.keys(byLiv).map(function (id) { return { id: id, bacs: byLiv[id] }; }).sort(function (a, b) { return b.bacs - a.bacs; });
  }

  function render(content) {
    var livreurs = DB.list("livreurs").slice().sort(function (a, b) { return DB.livreurNomComplet(a).localeCompare(DB.livreurNomComplet(b), "fr"); });
    if (!selectedLivreurId || !livreurs.some(function (l) { return l.id === selectedLivreurId; })) {
      selectedLivreurId = livreurs.length ? livreurs[0].id : null;
    }

    content.innerHTML =
      '<div class="card">' +
        '<div class="card-header"><div><h2>Sélection</h2><p>Choisissez un livreur et une période pour afficher sa fiche de performance.</p></div>' +
          (livreurs.length ? '<button class="btn btn-pdf" id="btnExportPerfPdf">' + LM.icon("file") + ' Exporter en PDF</button>' : '') +
        '</div>' +
        (livreurs.length ?
          '<div class="form-row" style="margin-bottom:6px;">' +
            '<div class="field" style="max-width:360px;"><label>Livreur</label><select id="selLivreur">' +
              livreurs.map(function (l) { return '<option value="' + l.id + '"' + (l.id === selectedLivreurId ? " selected" : "") + '>' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</option>'; }).join("") +
            '</select></div>' +
          '</div>' +
          '<div class="flex gap-8" style="flex-wrap:wrap;margin-bottom:14px;" id="presetRow"></div>' +
          '<div class="form-row" id="customRow" style="' + (period.preset === "custom" ? "" : "display:none;") + '">' +
            '<div class="field"><label>Du</label><input type="date" id="customStart" value="' + period.start + '" /></div>' +
            '<div class="field"><label>Au</label><input type="date" id="customEnd" value="' + period.end + '" /></div>' +
            '<div class="field" style="align-self:flex-end;"><button class="btn btn-secondary" id="applyCustom">Appliquer</button></div>' +
          '</div>' :
          '<p class="text-sm">Aucun livreur enregistré pour le moment. Ajoutez-en depuis la page <strong>Livreurs</strong>.</p>'
        ) +
      '</div>' +
      '<div id="perfBody"></div>';

    if (!livreurs.length) return;

    document.getElementById("btnExportPerfPdf").addEventListener("click", function () { openExportPerfPdfModal(livreurs); });

    document.getElementById("selLivreur").addEventListener("change", function (e) {
      selectedLivreurId = e.target.value;
      journalPage = 1;
      renderBody();
    });

    renderPresetRow();
    renderBody();

    function renderPresetRow() {
      var presets = [
        { key: "7j", label: "7 derniers jours" },
        { key: "30j", label: "30 derniers jours" },
        { key: "90j", label: "90 derniers jours" },
        { key: "mois_courant", label: "Mois en cours" },
        { key: "mois_dernier", label: "Mois dernier" },
        { key: "custom", label: "Période personnalisée" }
      ];
      var row = document.getElementById("presetRow");
      row.innerHTML = presets.map(function (p) {
        return '<button class="btn btn-sm ' + (period.preset === p.key ? "btn-primary" : "btn-secondary") + '" data-preset="' + p.key + '">' + p.label + '</button>';
      }).join("");
      row.querySelectorAll("[data-preset]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var key = btn.getAttribute("data-preset");
          if (key === "custom") { period.preset = "custom"; document.getElementById("customRow").style.display = ""; renderPresetRow(); return; }
          applyPreset(key);
          renderPresetRow();
          journalPage = 1;
          renderBody();
        });
      });
      var applyCustomBtn = document.getElementById("applyCustom");
      if (applyCustomBtn) {
        applyCustomBtn.addEventListener("click", function () {
          var s = document.getElementById("customStart").value, e = document.getElementById("customEnd").value;
          if (!s || !e || s > e) { LM.toast("Plage de dates invalide.", "danger"); return; }
          period.preset = "custom"; period.start = s; period.end = e;
          journalPage = 1;
          renderBody();
        });
      }
    }

    // ------------------------------------------------------------------
    // Corps de la fiche (tout ce qui dépend du livreur/période sélectionnés)
    // ------------------------------------------------------------------
    function renderBody() {
      var panel = document.getElementById("perfBody");
      var liv = DB.get("livreurs", selectedLivreurId);
      if (!liv) { panel.innerHTML = ""; return; }

      var rows = DB.list("livraisons").filter(function (r) { return r.livreurId === selectedLivreurId && r.date >= period.start && r.date <= period.end; });
      var prevRange = previousPeriodRange();
      var prevRows = DB.list("livraisons").filter(function (r) { return r.livreurId === selectedLivreurId && r.date >= prevRange.start && r.date <= prevRange.end; });

      panel.innerHTML =
        profileCardHtml(liv) +
        kpiRowsHtml(rows, prevRows) +
        chartsHtml() +
        '<div id="perfBestWorst"></div>' +
        primeCardHtml(liv) +
        vehiculeCardHtml(liv) +
        journalCardHtml();

      mountCharts(rows);
      mountBestWorst(rows);
      mountJournal(rows);
    }

    // ---------------- 5 meilleurs / 5 pires jours ----------------
    // Regroupe les entrées du livreur par jour (plusieurs entrepôts le même jour = un seul jour) et
    // ne retient que les jours où le nombre de commandes est > 0. Les deux listes ne se recoupent
    // jamais : s'il y a moins de 10 jours, les « pires » sont les jours restants.
    function mountBestWorst(rows) {
      var host = document.getElementById("perfBestWorst");
      if (!host) return;
      var byDay = {};
      rows.forEach(function (r) {
        var d = byDay[r.date];
        if (!d) d = byDay[r.date] = { date: r.date, cmd: 0, bacs: 0, km: 0, retards: 0 };
        d.cmd += Number(r.nbLivraisons) || 0;
        d.bacs += Number(r.nbBacs) || 0;
        d.km += Number(r.km) || 0;
        var ret = DB.retardPourLivraison(r.id);
        d.retards += ret ? (Number(ret.nbLivraisonsRetard) || 0) : 0;
      });
      var days = Object.keys(byDay).map(function (k) {
        var d = byDay[k];
        d.taux = d.cmd ? d.retards / d.cmd * 100 : 0;
        return d;
      }).filter(function (d) { return d.cmd > 0; });
      var crit = BW_CRITERIA[bwCriterion] || BW_CRITERIA.commandes;
      days.sort(function (a, b) {
        var diff = crit.best === "high" ? (b[crit.field] - a[crit.field]) : (a[crit.field] - b[crit.field]);
        if (diff !== 0) return diff;
        if (b.cmd !== a.cmd) return b.cmd - a.cmd;
        return a.date < b.date ? 1 : -1;
      });
      var best = days.slice(0, 5);
      var worst = days.slice(Math.max(5, days.length - 5)).reverse();

      function dayLabel(iso) {
        var wd = new Date(iso + "T00:00:00").toLocaleDateString("fr-FR", { weekday: "short" });
        return wd + " " + DB.fmtDate(iso);
      }
      function table(list, emptyMsg) {
        if (!list.length) return '<p class="text-faint text-sm" style="margin:8px 0 0;">' + emptyMsg + '</p>';
        return '<div class="table-wrap"><table class="bw-table"><thead><tr><th>#</th><th>Jour</th>' +
          '<th class="num' + (crit.field === "cmd" ? ' bw-hl' : '') + '">Commandes</th>' +
          '<th class="num' + (crit.field === "bacs" ? ' bw-hl' : '') + '">Bacs</th>' +
          '<th class="num">Km</th>' +
          '<th class="num' + (crit.field === "taux" ? ' bw-hl' : '') + '">Retards</th></tr></thead><tbody>' +
          list.map(function (d, i) {
            return '<tr><td class="text-faint">' + (i + 1) + '</td>' +
              '<td class="text-sm" style="white-space:nowrap;">' + LM.escapeHtml(dayLabel(d.date)) + '</td>' +
              '<td class="num' + (crit.field === "cmd" ? ' bw-hl' : '') + '">' + DB.fmtNum(d.cmd) + '</td>' +
              '<td class="num' + (crit.field === "bacs" ? ' bw-hl' : '') + '">' + DB.fmtNum(d.bacs) + '</td>' +
              '<td class="num">' + DB.fmtNum(Math.round(d.km)) + '</td>' +
              '<td class="num' + (crit.field === "taux" ? ' bw-hl' : '') + '">' + DB.fmtNum(d.retards) + ' <span class="text-faint">(' + d.taux.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + ' %)</span></td></tr>';
          }).join("") + '</tbody></table></div>';
      }
      var sub = crit.best === "high"
        ? 'Jours où le livreur a eu au moins une commande, classés par <strong>' + crit.label.toLowerCase() + '</strong> (du plus élevé au plus faible).'
        : 'Jours où le livreur a eu au moins une commande, classés par <strong>' + crit.label.toLowerCase() + '</strong> (le plus bas est le meilleur).';
      host.innerHTML =
        '<div class="card">' +
          '<div class="card-header"><div><h3>5 meilleurs et 5 pires jours</h3><p class="text-sm">' + sub + '</p></div>' +
            '<div class="flex gap-8" style="flex-wrap:wrap;">' +
              Object.keys(BW_CRITERIA).map(function (k) {
                return '<button type="button" class="btn btn-sm ' + (k === bwCriterion ? 'btn-primary' : 'btn-secondary') + '" data-bwcrit="' + k + '">' + BW_CRITERIA[k].label + '</button>';
              }).join("") +
            '</div></div>' +
          '<div class="grid grid-2">' +
            '<div><div class="bw-title bw-good">' + LM.icon("trend") + ' 5 meilleurs jours</div>' + table(best, "Aucun jour avec des commandes sur la période.") + '</div>' +
            '<div><div class="bw-title bw-bad">' + LM.icon("retard") + ' 5 pires jours</div>' + table(worst, days.length ? "Pas assez de jours pour établir un classement des pires jours." : "Aucun jour avec des commandes sur la période.") + '</div>' +
          '</div>' +
        '</div>';
      host.querySelectorAll("[data-bwcrit]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          bwCriterion = btn.getAttribute("data-bwcrit");
          mountBestWorst(rows);
        });
      });
    }

    // ---------------- Profil ----------------
    function profileCardHtml(liv) {
      var statut = STATUTS_LIV[liv.statut] || STATUTS_LIV.inactif;
      var initials = ((liv.prenom || "?")[0] + (liv.nom || "?")[0]).toUpperCase();
      var ents = (liv.entrepotIds || []).map(function (id) { return DB.get("entrepots", id); }).filter(Boolean);
      var veh = liv.vehiculeId ? DB.get("vehicules", liv.vehiculeId) : null;
      return '<div class="card">' +
        '<div class="flex gap-16" style="align-items:flex-start;flex-wrap:wrap;margin-top:14px;">' +
          '<span class="avatar" style="width:56px;height:56px;font-size:1.3rem;flex-shrink:0;">' + initials + '</span>' +
          '<div style="flex:1;min-width:240px;">' +
            '<div class="flex gap-10" style="align-items:center;flex-wrap:wrap;"><h2 style="margin:0;">' + LM.escapeHtml(DB.livreurNomComplet(liv)) + '</h2><span class="badge ' + statut.cls + '">' + statut.label + '</span></div>' +
            '<p class="text-sm text-faint" style="margin:4px 0 12px;">' + LM.escapeHtml(liv.zone || "Zone non renseignée") + (liv.dateEmbauche ? ' — embauché(e) le ' + DB.fmtDate(liv.dateEmbauche) : '') + '</p>' +
            '<div class="flex gap-18" style="flex-wrap:wrap;">' +
              infoChip("Téléphone", liv.telephone) +
              infoChip("Email", liv.email) +
              infoChip("Permis", liv.permis) +
              infoChip("Entrepôts", ents.length ? ents.map(function (e) { return e.nom; }).join(", ") : "Non rattaché") +
              infoChip("Véhicule", veh ? (veh.plaque + " (" + veh.type + ")") : "Aucun") +
            '</div>' +
            (Array.isArray(liv.tags) && liv.tags.length ? '<p class="text-faint text-sm icon-inline" style="margin-top:10px;">' + LM.icon("tag") + ' ' + liv.tags.map(function (t) { return LM.escapeHtml(t); }).join(", ") + '</p>' : '') +
          '</div>' +
        '</div>' +
      '</div>';
    }

    function infoChip(label, value) {
      return '<div><div class="text-faint" style="font-size:0.72rem;text-transform:uppercase;letter-spacing:.03em;">' + label + '</div><div class="text-sm">' + (value ? LM.escapeHtml(value) : "—") + '</div></div>';
    }

    // ---------------- KPIs ----------------
    function kpiRowsHtml(rows, prevRows) {
      var nbLivraisons = sumField(rows, "nbLivraisons"), nbBacs = sumField(rows, "nbBacs"), km = sumField(rows, "km"), retard = sumRetard(rows);
      var prevLivraisons = sumField(prevRows, "nbLivraisons"), prevBacs = sumField(prevRows, "nbBacs"), prevKm = sumField(prevRows, "km"), prevRetard = sumRetard(prevRows);

      var joursSet = {};
      rows.forEach(function (r) { joursSet[r.date] = true; });
      var nbJours = Object.keys(joursSet).length;
      var moyenneBacsJour = nbJours ? nbBacs / nbJours : 0;
      var ranking = computeTeamRanking(period.start, period.end);
      var rankIdx = ranking.findIndex(function (r) { return r.id === selectedLivreurId; });
      var rankLabel = rankIdx >= 0 ? ("#" + (rankIdx + 1) + " / " + ranking.length) : "—";
      var tauxRetard = nbLivraisons ? (retard / nbLivraisons * 100) : 0;

      return '<div class="grid grid-4" style="margin:22px 0;">' +
          kpi("truck", "Livraisons", DB.fmtNum(nbLivraisons), trendHtml(nbLivraisons, prevLivraisons)) +
          kpi("box", "Bacs livrés", DB.fmtNum(nbBacs), trendHtml(nbBacs, prevBacs)) +
          kpi("zones", "Kilomètres parcourus", DB.fmtNum(Math.round(km)), trendHtml(km, prevKm)) +
          kpi("retard", "Livraisons en retard", DB.fmtNum(retard), trendHtml(retard, prevRetard)) +
        '</div>' +
        '<div class="grid grid-4" style="margin-bottom:22px;">' +
          kpi("clock", "Jours travaillés", DB.fmtNum(nbJours)) +
          kpi("box", "Moyenne bacs / jour", moyenneBacsJour.toLocaleString("fr-FR", { maximumFractionDigits: 1 })) +
          kpi("trend", "Rang équipe (bacs livrés)", rankLabel) +
          kpi("retard", "Taux de retard", nbLivraisons ? tauxRetard.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " %" : "—") +
        '</div>';
    }

    // ---------------- Graphiques ----------------
    function chartsHtml() {
      return '<div class="grid grid-2">' +
        '<div class="card"><h3>Bacs livrés par jour</h3><p class="text-sm">Sur la période sélectionnée.</p><div id="perfChartLine" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Répartition des livraisons par entrepôt</h3><p class="text-sm">Part de chaque site pour ce livreur sur la période.</p><div id="perfChartDonut" style="margin-top:10px;"></div></div>' +
      '</div>' +
      '<div class="grid grid-2">' +
        '<div class="card"><h3>Retards : motifs les plus fréquents</h3><p class="text-sm">D\'après les signalements de la page <strong>Retards</strong> liés à ce livreur (liste personnalisable depuis Annexes).</p><div id="perfChartMotifs" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Clients livrés en retard</h3><p class="text-sm">Nombre de signalements par client, sur la période sélectionnée.</p><div id="perfChartClients" style="margin-top:10px;"></div></div>' +
      '</div>';
    }

    function mountCharts(rows) {
      var byDay = {};
      rows.forEach(function (r) { byDay[r.date] = (byDay[r.date] || 0) + (Number(r.nbBacs) || 0); });
      var days = [];
      var d0 = new Date(period.start), d1 = new Date(period.end);
      for (var d = new Date(d0); d <= d1; d.setDate(d.getDate() + 1)) days.push(d.toISOString().slice(0, 10));
      var labels = days.map(function (iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); });
      var data = days.map(function (iso) { return byDay[iso] || 0; });
      LMCharts.lineChart(document.getElementById("perfChartLine"), { labels: labels, series: [{ name: "Bacs", data: data }], height: 240 });

      var byEnt = {};
      rows.forEach(function (r) {
        var k = r.entrepotId || ("n:" + DB.normalizeStr(r.entrepotNom || ""));
        var label = r.entrepotId ? (DB.entrepotNom(r.entrepotId) || r.entrepotNom || "Entrepôt inconnu") : (r.entrepotNom || "Non renseigné");
        if (!byEnt[k]) byEnt[k] = { label: label, val: 0 };
        byEnt[k].val += Number(r.nbLivraisons) || 0;
      });
      var entList = Object.keys(byEnt).map(function (k) { return byEnt[k]; }).sort(function (a, b) { return b.val - a.val; });
      LMCharts.donutChart(document.getElementById("perfChartDonut"), { data: entList.map(function (e) { return { label: e.label, value: e.val }; }), height: 220 });

      // Retards de ce livreur sur la période : motifs (justificatifs) et clients concernés,
      // repris des signalements de la page Retards (DB.retardPourLivraison / r.clients).
      var byMotif = {}, byClient = {};
      rows.forEach(function (r) {
        var ret = DB.retardPourLivraison(r.id);
        if (!ret) return;
        (ret.clients || []).forEach(function (c) {
          (c.justifications || []).forEach(function (key) {
            if (!byMotif[key]) byMotif[key] = { label: DB.listeLabel("motifsRetard", key) || "Justificatif supprimé", n: 0 };
            byMotif[key].n++;
          });
          var clientLabel = DB.clientNom(c.clientId) || "Client supprimé";
          if (!byClient[c.clientId]) byClient[c.clientId] = { label: clientLabel, n: 0 };
          byClient[c.clientId].n++;
        });
      });
      var motifList = Object.keys(byMotif).map(function (k) { return byMotif[k]; }).sort(function (a, b) { return b.n - a.n; });
      LMCharts.barChart(document.getElementById("perfChartMotifs"), {
        labels: motifList.map(function (m) { return m.label; }),
        series: [{ name: "Sélections", data: motifList.map(function (m) { return m.n; }) }],
        height: 240
      });
      var clientList = Object.keys(byClient).map(function (k) { return byClient[k]; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 8);
      LMCharts.barChart(document.getElementById("perfChartClients"), {
        labels: clientList.map(function (c) { return c.label; }),
        series: [{ name: "Signalements", data: clientList.map(function (c) { return c.n; }) }],
        height: 240
      });
    }

    // ---------------- Primes ----------------
    function primeCardHtml(liv) {
      var calc = DB.computePrimePeriode(liv.id, period.start, period.end);
      var allAdj = DB.list("primesAjustements").filter(function (a) { return a.livreurId === liv.id; })
        .slice().sort(function (a, b) { return (b.periodeDebut || "").localeCompare(a.periodeDebut || ""); });
      var historyRows = allAdj.slice(0, 8);

      return '<div class="card">' +
        '<div class="card-header"><div><h2>Primes</h2><p>Calcul jour par jour sur la période sélectionnée (' + DB.fmtDate(period.start) + ' → ' + DB.fmtDate(period.end) + ').</p></div></div>' +
        '<div class="grid grid-4" style="margin-bottom:18px;">' +
          miniStat("Jours travaillés", DB.fmtNum(calc.nbJours)) +
          miniStat("Paliers atteints", LM.escapeHtml(calc.tierLabel)) +
          miniStat("Prime barème", DB.fmtEUR(calc.bareme)) +
          miniStat("Total (barème + ajustements)", DB.fmtEUR(calc.total)) +
        '</div>' +
        (historyRows.length ?
          '<h3>Historique des ajustements manuels (' + allAdj.length + ')</h3>' +
          '<div class="table-wrap"><table><thead><tr><th>Période</th><th class="num">Montant</th><th>Motif</th></tr></thead><tbody>' +
            historyRows.map(function (a) {
              var periodeStr = a.periodeDebut === a.periodeFin ? DB.fmtDate(a.periodeDebut) : (DB.fmtDate(a.periodeDebut) + " → " + DB.fmtDate(a.periodeFin));
              return '<tr><td class="text-sm">' + periodeStr + '</td><td class="num">' + (a.montant > 0 ? "+" : "") + DB.fmtEUR(a.montant) + '</td><td class="text-sm">' + (a.motif ? LM.escapeHtml(a.motif) : '<span class="text-faint">—</span>') + '</td></tr>';
            }).join("") +
          '</tbody></table></div>' +
          (allAdj.length > historyRows.length ? '<p class="text-sm text-faint">Affichage limité aux 8 plus récents.</p>' : '') +
          '<p class="text-sm text-faint">Ajoutez ou modifiez des primes ponctuelles depuis la fiche détaillée d\'une entrée du journal (bouton "Voir" ci-dessous), ou ajustez la période affichée depuis la page <strong>Primes</strong>.</p>'
          : '<p class="text-sm text-faint">Aucun ajustement manuel enregistré pour ce livreur. Ajoutez-en depuis la fiche détaillée d\'une entrée du journal (bouton "Voir" ci-dessous) ou depuis la page <strong>Primes</strong>.</p>') +
      '</div>';
    }

    function miniStat(label, value) {
      return '<div><div class="text-sm text-faint">' + label + '</div><div style="font-weight:700;font-size:1.05rem;">' + value + '</div></div>';
    }

    // ---------------- Véhicule & réparations ----------------
    function vehiculeCardHtml(liv) {
      var veh = liv.vehiculeId ? DB.get("vehicules", liv.vehiculeId) : null;
      if (!veh) {
        return '<div class="card"><h2>Véhicule</h2><p class="text-sm text-faint">Aucun véhicule assigné à ce livreur.</p></div>';
      }
      var statut = VEH_STATUTS_LOCAL[veh.statut] || VEH_STATUTS_LOCAL.service;
      var tickets = DB.list("ticketsReparation").filter(function (t) { return t.materielType === "vehicule" && t.materielId === veh.id; });
      var ouverts = tickets.filter(function (t) { return t.statut === "nouveau" || t.statut === "en_cours"; })
        .sort(function (a, b) { return (b.dateCreation || "").localeCompare(a.dateCreation || ""); });
      var recents = tickets.filter(function (t) { return t.statut === "termine"; })
        .sort(function (a, b) { return (b.dateFin || "").localeCompare(a.dateFin || ""); }).slice(0, 5);
      var nbTerminees = tickets.filter(function (t) { return t.statut === "termine"; }).length;

      return '<div class="card">' +
        '<div class="card-header"><div><h2>Véhicule assigné</h2><p>' + LM.escapeHtml(veh.plaque) + ' — ' + LM.escapeHtml(veh.type || "") + '</p></div>' +
          '<span class="badge ' + statut.cls + '">' + statut.label + '</span>' +
        '</div>' +
        '<div class="grid grid-4" style="margin-bottom:16px;">' +
          miniStat("Kilométrage", DB.fmtNum(veh.km)) +
          miniStat("Prochain entretien", DB.fmtDate(veh.prochainEntretien)) +
          miniStat("Tickets ouverts", DB.fmtNum(ouverts.length)) +
          miniStat("Réparations terminées", DB.fmtNum(nbTerminees)) +
        '</div>' +
        (ouverts.length ?
          '<h3>Tickets ouverts</h3>' +
          '<div class="table-wrap" style="margin-bottom:16px;"><table><thead><tr><th>Titre</th><th>Priorité</th><th>Statut</th><th>Créé le</th></tr></thead><tbody>' +
            ouverts.map(function (t) {
              return '<tr><td>' + LM.escapeHtml(t.titre) + '</td><td><span class="badge ' + (PRIORITE_CLS[t.priorite] || "badge-info") + '">' + LM.escapeHtml(t.priorite) + '</span></td><td>' + (STATUT_TICKET_LABELS[t.statut] || t.statut) + '</td><td class="text-sm">' + DB.fmtDate(t.dateCreation) + '</td></tr>';
            }).join("") +
          '</tbody></table></div>' : '') +
        (recents.length ?
          '<h3>Réparations récentes</h3>' +
          '<div class="table-wrap"><table><thead><tr><th>Titre</th><th>Terminé le</th><th class="num">Coût</th></tr></thead><tbody>' +
            recents.map(function (t) {
              return '<tr><td>' + LM.escapeHtml(t.titre) + '</td><td class="text-sm">' + DB.fmtDate(t.dateFin) + '</td><td class="num">' + (t.cout !== "" && t.cout !== undefined && t.cout !== null ? DB.fmtEUR(t.cout) : "—") + '</td></tr>';
            }).join("") +
          '</tbody></table></div>' :
          (ouverts.length ? '' : '<p class="text-sm text-faint">Aucun historique de réparation pour ce véhicule.</p>')) +
      '</div>';
    }

    // ---------------- Journal ----------------
    function journalCardHtml() {
      return '<div class="card">' +
        '<div class="card-header"><div><h2>Journal des livraisons</h2><p>Entrées de ce livreur sur la période sélectionnée. Le retard est lié aux signalements de la page <strong>Retards</strong>.</p></div></div>' +
        '<div class="table-wrap"><table><thead><tr><th>Date</th><th>Entrepôt</th><th class="num">Livraisons</th><th class="num">Bacs</th><th class="num">Km</th><th>Retard</th><th></th></tr></thead><tbody id="perfJournalBody"></tbody></table></div>' +
        '<div class="flex gap-10" style="margin-top:14px;align-items:center;justify-content:flex-end;" id="perfJournalPager"></div>' +
      '</div>';
    }

    function mountJournal(rows) {
      var sorted = rows.slice().sort(function (a, b) { return b.date.localeCompare(a.date); });
      var totalPages = Math.max(1, Math.ceil(sorted.length / JOURNAL_PAGE_SIZE));
      if (journalPage > totalPages) journalPage = totalPages;
      var pageRows = sorted.slice((journalPage - 1) * JOURNAL_PAGE_SIZE, journalPage * JOURNAL_PAGE_SIZE);

      var tbody = document.getElementById("perfJournalBody");
      if (!pageRows.length) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="7">Aucune livraison sur cette période.</td></tr>';
      } else {
        tbody.innerHTML = pageRows.map(function (r) {
          var entLabel = r.entrepotId ? (DB.entrepotNom(r.entrepotId) || r.entrepotNom || "Entrepôt inconnu") : (r.entrepotNom || "Non renseigné");
          var ret = DB.retardPourLivraison(r.id);
          var n = ret ? (Number(ret.nbLivraisonsRetard) || 0) : 0;
          return '<tr>' +
            '<td>' + DB.fmtDate(r.date) + '</td>' +
            '<td>' + LM.escapeHtml(entLabel) + '</td>' +
            '<td class="num">' + DB.fmtNum(r.nbLivraisons) + '</td>' +
            '<td class="num">' + DB.fmtNum(r.nbBacs) + '</td>' +
            '<td class="num">' + DB.fmtNum(r.km) + '</td>' +
            '<td>' + (n > 0 ? '<span class="badge badge-warning">' + n + ' en retard</span>' : '<span class="text-faint">Aucun</span>') + '</td>' +
            '<td class="actions">' +
              '<button class="btn btn-ghost btn-sm btn-icon" data-view="' + r.id + '" title="Voir le détail">' + LM.icon("eye") + '</button>' +
              '<button class="btn btn-ghost btn-sm btn-icon" data-retard="' + r.id + '" title="Gérer le retard">' + LM.icon("retard") + '</button>' +
            '</td>' +
          '</tr>';
        }).join("");
        tbody.querySelectorAll("[data-view]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var r = DB.get("livraisons", btn.getAttribute("data-view"));
            if (r && window.LMApp && window.LMApp.openLivraisonDetail) window.LMApp.openLivraisonDetail(r, renderBody);
          });
        });
        tbody.querySelectorAll("[data-retard]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var r = DB.get("livraisons", btn.getAttribute("data-retard"));
            if (r && window.LMApp && window.LMApp.openRetardForm) window.LMApp.openRetardForm(r, renderBody);
          });
        });
      }

      var pager = document.getElementById("perfJournalPager");
      pager.innerHTML =
        '<button class="btn btn-secondary btn-sm" id="perfPrevPage"' + (journalPage <= 1 ? " disabled" : "") + '>Précédent</button>' +
        '<span class="text-sm">Page ' + journalPage + ' / ' + totalPages + '</span>' +
        '<button class="btn btn-secondary btn-sm" id="perfNextPage"' + (journalPage >= totalPages ? " disabled" : "") + '>Suivant</button>';
      var prevBtn = document.getElementById("perfPrevPage"), nextBtn = document.getElementById("perfNextPage");
      if (prevBtn) prevBtn.addEventListener("click", function () { journalPage--; renderBody(); });
      if (nextBtn) nextBtn.addEventListener("click", function () { journalPage++; renderBody(); });
    }
  }

  // ------------------------------------------------------------------
  // Export PDF : une ou plusieurs fiches de performance (période + livreurs au choix, par défaut
  // le livreur actuellement affiché), chaque livreur démarrant sur une nouvelle page à l'impression.
  // Les sections (profil, KPI, primes, véhicule/réparations, journal) sont sélectionnables.
  // ------------------------------------------------------------------
  function openExportPerfPdfModal(livreurs) {
    LM.openModal({
      title: "Exporter la fiche de performance en PDF",
      wide: true,
      bodyHtml:
        '<p class="text-sm text-faint" style="margin-top:0;">Générez une fiche imprimable pour un ou plusieurs livreurs, sur la période de votre choix.</p>' +
        '<div class="form-row">' +
          '<div class="field"><label>Du</label><input type="date" id="perfPdfStart" value="' + period.start + '" /></div>' +
          '<div class="field"><label>Au</label><input type="date" id="perfPdfEnd" value="' + period.end + '" /></div>' +
        '</div>' +
        '<div class="field">' +
          '<label>Livreurs à inclure</label>' +
          '<div class="flex gap-10" style="margin-bottom:8px;">' +
            '<button type="button" class="btn btn-ghost btn-sm" id="perfPdfAll">Tout cocher</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" id="perfPdfNone">Tout décocher</button>' +
          '</div>' +
          '<div class="planning-livreur-chip-list">' +
            livreurs.map(function (l) {
              return '<label class="planning-livreur-check"><input type="checkbox" data-perfpdfliv="' + l.id + '"' + (l.id === selectedLivreurId ? " checked" : "") + ' /> ' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</label>';
            }).join("") +
          '</div>' +
        '</div>' +
        '<div class="field">' +
          '<label>Sections à inclure</label>' +
          [
            { key: "profil", label: "Profil & informations" },
            { key: "kpis", label: "Indicateurs clés (KPI, évolution et ponctualité)" },
            { key: "graphiques", label: "Graphiques (bacs par jour, entrepôts, motifs, clients en retard)" },
            { key: "jours", label: "5 meilleurs et 5 pires jours" },
            { key: "primes", label: "Primes" },
            { key: "vehicule", label: "Véhicule & réparations" },
            { key: "journal", label: "Journal des livraisons (avec détail des retards)" }
          ].map(function (s) {
            return '<label class="checkbox-row" style="margin-bottom:8px;"><input type="checkbox" data-perfpdfsection="' + s.key + '" checked /> ' + s.label + '</label>';
          }).join("") +
        '</div>',
      footerHtml:
        '<button class="btn btn-secondary" id="cancelBtn">Annuler</button>' +
        '<button class="btn btn-pdf" id="perfPdfGo">' + LM.icon("file") + ' Générer le PDF</button>',
      onMount: function (modal) {
        modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
        modal.querySelector("#perfPdfAll").addEventListener("click", function () {
          modal.querySelectorAll("[data-perfpdfliv]").forEach(function (cb) { cb.checked = true; });
        });
        modal.querySelector("#perfPdfNone").addEventListener("click", function () {
          modal.querySelectorAll("[data-perfpdfliv]").forEach(function (cb) { cb.checked = false; });
        });
        modal.querySelector("#perfPdfGo").addEventListener("click", function () {
          var start = modal.querySelector("#perfPdfStart").value;
          var end = modal.querySelector("#perfPdfEnd").value;
          if (!start || !end || start > end) { LM.toast("Période invalide.", "danger"); return; }
          var selectedIds = Array.prototype.slice.call(modal.querySelectorAll("[data-perfpdfliv]"))
            .filter(function (cb) { return cb.checked; })
            .map(function (cb) { return cb.getAttribute("data-perfpdfliv"); });
          if (!selectedIds.length) { LM.toast("Sélectionnez au moins un livreur.", "danger"); return; }
          var sections = {};
          Array.prototype.slice.call(modal.querySelectorAll("[data-perfpdfsection]")).forEach(function (cb) {
            sections[cb.getAttribute("data-perfpdfsection")] = cb.checked;
          });
          if (!Object.keys(sections).some(function (k) { return sections[k]; })) { LM.toast("Sélectionnez au moins une section à inclure.", "danger"); return; }
          var selectedLivreurs = selectedIds.map(function (id) { return DB.get("livreurs", id); }).filter(Boolean)
            .sort(function (a, b) { return DB.livreurNomComplet(a).localeCompare(DB.livreurNomComplet(b), "fr"); });
          LM.closeModal();
          exportPerfPdf(selectedLivreurs, start, end, sections);
        });
      }
    });
  }

  function pdfEtatBadge(cls, label) { return '<span class="pr-badge ' + cls + '">' + label + '</span>'; }

  function exportPerfPdf(selectedLivreurs, start, end, sections) {
    var periodeLabel = "Période : " + DB.fmtDate(start) + " → " + DB.fmtDate(end);
    var sectionLabels = { profil: "Profil", kpis: "KPI", graphiques: "Graphiques", jours: "Meilleurs/pires jours", primes: "Primes", vehicule: "Véhicule", journal: "Journal" };
    var sectionsIncluses = Object.keys(sectionLabels).filter(function (k) { return sections[k]; }).map(function (k) { return sectionLabels[k]; }).join(", ");
    var subtitle = LM.escapeHtml(periodeLabel + "\n" + selectedLivreurs.length + " livreur(s) — Sections : " + sectionsIncluses);

    var nbJPeriode = DB.daysBetweenIso(start, end) + 1;
    var pEndIso = DB.isoAddDays(start, -1), pStartIso = DB.isoAddDays(pEndIso, -(nbJPeriode - 1));
    function pdfTrend(cur, prev, lowerIsBetter) {
      if (!prev) return '<div class="pr-kpi-sub">Pas de période de référence</div>';
      var pc = Math.round((cur - prev) / prev * 100);
      var good = lowerIsBetter ? pc < 0 : pc > 0, bad = lowerIsBetter ? pc > 0 : pc < 0;
      return '<div class="pr-kpi-sub ' + (good ? "up" : bad ? "down" : "") + '">' + (pc > 0 ? "▲ +" : pc < 0 ? "▼ " : "→ ") + pc + ' % vs période précédente</div>';
    }
    var PC = LM.PR_COL;

    var body = selectedLivreurs.map(function (liv, idx) {
      var rows = DB.list("livraisons").filter(function (r) { return r.livreurId === liv.id && r.date >= start && r.date <= end; });
      var prevRows = DB.list("livraisons").filter(function (r) { return r.livreurId === liv.id && r.date >= pStartIso && r.date <= pEndIso; });
      var statut = STATUTS_LIV[liv.statut] || STATUTS_LIV.inactif;
      var statutBadgeCls = { actif: "pr-badge-success", conge: "pr-badge-info", arret: "pr-badge-warning", inactif: "pr-badge-neutral" };

      var html = '<div' + (idx > 0 ? ' class="pr-pagebreak"' : '') + '>';
      html += '<div class="pr-section-title" style="margin-top:' + (idx > 0 ? "0" : "20px") + ';">' + LM.escapeHtml(DB.livreurNomComplet(liv)) + ' ' + pdfEtatBadge(statutBadgeCls[liv.statut] || "pr-badge-neutral", statut.label) + '</div>';

      if (sections.profil) {
        var ents = (liv.entrepotIds || []).map(function (id) { return DB.get("entrepots", id); }).filter(Boolean);
        var veh = liv.vehiculeId ? DB.get("vehicules", liv.vehiculeId) : null;
        var infos = [
          "Zone : " + (liv.zone ? LM.escapeHtml(liv.zone) : "—"),
          liv.dateEmbauche ? "Embauché(e) le " + DB.fmtDate(liv.dateEmbauche) : "",
          "Téléphone : " + (liv.telephone ? LM.escapeHtml(liv.telephone) : "—"),
          "Email : " + (liv.email ? LM.escapeHtml(liv.email) : "—"),
          "Permis : " + (liv.permis ? LM.escapeHtml(liv.permis) : "—"),
          "Entrepôts : " + (ents.length ? ents.map(function (e) { return LM.escapeHtml(e.nom); }).join(", ") : "Non rattaché"),
          "Véhicule : " + (veh ? (LM.escapeHtml(veh.plaque) + " (" + LM.escapeHtml(veh.type || "") + ")") : "Aucun")
        ].filter(Boolean);
        html += '<p style="font-size:11.5px;color:#374151;margin:0 0 14px;">' + infos.join(" &nbsp;·&nbsp; ") + '</p>';
        if (Array.isArray(liv.tags) && liv.tags.length) html += '<p style="font-size:11.5px;color:#374151;margin:-8px 0 14px;">Étiquettes : ' + liv.tags.map(function (t) { return LM.escapeHtml(t); }).join(", ") + '</p>';
      }

      if (sections.kpis) {
        var nbLivraisons = sumField(rows, "nbLivraisons"), nbBacs = sumField(rows, "nbBacs"), km = sumField(rows, "km"), retard = sumRetard(rows);
        var joursSet = {};
        rows.forEach(function (r) { joursSet[r.date] = true; });
        var nbJours = Object.keys(joursSet).length;
        var moyenneBacsJour = nbJours ? nbBacs / nbJours : 0;
        var ranking = computeTeamRanking(start, end);
        var rankIdx = ranking.findIndex(function (r) { return r.id === liv.id; });
        var rankLabel = rankIdx >= 0 ? ("#" + (rankIdx + 1) + " / " + ranking.length) : "—";
        var tauxRetard = nbLivraisons ? (retard / nbLivraisons * 100) : 0;
        var pLiv = sumField(prevRows, "nbLivraisons"), pBacs = sumField(prevRows, "nbBacs"), pKm = sumField(prevRows, "km"), pRet = sumRetard(prevRows);
        html += '<div class="pr-kpis">' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Livraisons</div><div class="pr-kpi-value">' + DB.fmtNum(nbLivraisons) + '</div>' + pdfTrend(nbLivraisons, pLiv) + '</div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Bacs livrés</div><div class="pr-kpi-value">' + DB.fmtNum(nbBacs) + '</div>' + pdfTrend(nbBacs, pBacs) + '</div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Km parcourus</div><div class="pr-kpi-value">' + DB.fmtNum(Math.round(km)) + '</div>' + pdfTrend(km, pKm) + '</div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Livraisons en retard</div><div class="pr-kpi-value">' + DB.fmtNum(retard) + '</div>' + pdfTrend(retard, pRet, true) + '</div>' +
          '</div>' +
          '<div class="pr-kpis">' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Jours travaillés</div><div class="pr-kpi-value">' + DB.fmtNum(nbJours) + '</div></div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Moyenne bacs / jour</div><div class="pr-kpi-value">' + moyenneBacsJour.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + '</div></div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Rang équipe (bacs livrés)</div><div class="pr-kpi-value">' + rankLabel + '</div></div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Taux de retard</div><div class="pr-kpi-value">' + (nbLivraisons ? tauxRetard.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " %" : "—") + '</div></div>' +
          '</div>';
        // Ponctualité (entrées dont En avance / À l'heure sont renseignés).
        var pEarly = 0, pOnTime = 0, pLate = 0, pRowsN = 0;
        rows.forEach(function (r) {
          if (r.nbEnAvance == null && r.nbALHeure == null) return;
          if ((Number(r.nbEnAvance) || 0) + (Number(r.nbALHeure) || 0) === 0) return;
          pRowsN++;
          pEarly += Number(r.nbEnAvance) || 0; pOnTime += Number(r.nbALHeure) || 0; pLate += sumRetard([r]);
        });
        var pTot = pEarly + pOnTime + pLate;
        if (pRowsN) {
          html += '<div class="pr-kpis">' +
            '<div class="pr-kpi"><div class="pr-kpi-label">En avance</div><div class="pr-kpi-value" style="color:' + PC.early + ';">' + DB.fmtNum(pEarly) + '</div></div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">À l\'heure</div><div class="pr-kpi-value" style="color:' + PC.ontime + ';">' + DB.fmtNum(pOnTime) + '</div></div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">En retard (entrées renseignées)</div><div class="pr-kpi-value" style="color:' + PC.late + ';">' + DB.fmtNum(pLate) + '</div></div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Taux de ponctualité</div><div class="pr-kpi-value">' + (pTot ? (Math.round((pEarly + pOnTime) / pTot * 1000) / 10).toLocaleString("fr-FR") + " %" : "—") + '</div></div>' +
          '</div>';
        }
      }

      if (sections.graphiques) {
        var byDayP = {};
        rows.forEach(function (r) { byDayP[r.date] = (byDayP[r.date] || 0) + (Number(r.nbBacs) || 0); });
        var daysP = [];
        for (var dq = start; dq <= end && daysP.length < 400; dq = DB.isoAddDays(dq, 1)) daysP.push(dq);
        html += '<p style="font-size:12px;font-weight:700;margin:14px 0 6px;">Bacs livrés par jour</p>' +
          LM.prColumns(daysP.map(function (iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); }), [{ name: "Bacs", color: PC.primary, data: daysP.map(function (dd) { return byDayP[dd] || 0; }) }], { height: 130 });
        var byEntP = {};
        rows.forEach(function (r) {
          var lab = r.entrepotId ? (DB.entrepotNom(r.entrepotId) || r.entrepotNom || "Entrepôt inconnu") : (r.entrepotNom || "Non renseigné");
          byEntP[lab] = (byEntP[lab] || 0) + (Number(r.nbLivraisons) || 0);
        });
        var entListP = Object.keys(byEntP).map(function (k) { return { label: k, value: byEntP[k] }; }).sort(function (a, b) { return b.value - a.value; });
        var totEntP = entListP.reduce(function (a, e) { return a + e.value; }, 0);
        html += '<p style="font-size:12px;font-weight:700;margin:14px 0 6px;">Répartition des livraisons par entrepôt</p>' +
          (entListP.length ? LM.prBars(entListP.map(function (e) { return { label: e.label, value: e.value, text: DB.fmtNum(e.value) + " (" + (totEntP ? Math.round(e.value / totEntP * 100) : 0) + " %)" }; })) : '<p class="pr-empty">Aucune livraison sur la période.</p>');
        var byMotifP = {}, byClientP = {};
        rows.forEach(function (r) {
          var ret = DB.retardPourLivraison(r.id);
          if (!ret) return;
          (ret.clients || []).forEach(function (c) {
            var nom = DB.clientNom(c.clientId) || "Client supprimé";
            byClientP[nom] = (byClientP[nom] || 0) + 1;
            (c.justifications || []).forEach(function (key) {
              var lab = DB.listeLabel("motifsRetard", key) || "Justificatif supprimé";
              byMotifP[lab] = (byMotifP[lab] || 0) + 1;
            });
          });
        });
        var motifP = Object.keys(byMotifP).map(function (k) { return { label: k, value: byMotifP[k] }; }).sort(function (a, b) { return b.value - a.value; });
        var clientP = Object.keys(byClientP).map(function (k) { return { label: k, value: byClientP[k] }; }).sort(function (a, b) { return b.value - a.value; }).slice(0, 8);
        html += '<div class="pr-two"><div class="pr-avoid"><p style="font-size:12px;font-weight:700;margin:14px 0 6px;">Retards : motifs les plus fréquents</p>' +
          (motifP.length ? LM.prBars(motifP.map(function (m) { return { label: m.label, value: m.value, text: m.value, color: PC.late }; })) : '<p class="pr-empty">Aucun motif renseigné.</p>') + '</div>' +
          '<div class="pr-avoid"><p style="font-size:12px;font-weight:700;margin:14px 0 6px;">Clients livrés en retard</p>' +
          (clientP.length ? LM.prBars(clientP.map(function (m) { return { label: m.label, value: m.value, text: m.value, color: PC.late }; })) : '<p class="pr-empty">Aucun client en retard.</p>') + '</div></div>';
      }

      if (sections.jours) {
        var byDayJ = {};
        rows.forEach(function (r) {
          var dj = byDayJ[r.date] = byDayJ[r.date] || { date: r.date, cmd: 0, bacs: 0, km: 0, retards: 0 };
          dj.cmd += Number(r.nbLivraisons) || 0; dj.bacs += Number(r.nbBacs) || 0; dj.km += Number(r.km) || 0; dj.retards += sumRetard([r]);
        });
        var daysJ = Object.keys(byDayJ).map(function (k) { var dj = byDayJ[k]; dj.taux = dj.cmd ? dj.retards / dj.cmd * 100 : 0; return dj; }).filter(function (dj) { return dj.cmd > 0; });
        daysJ.sort(function (a, b) { return (b.cmd - a.cmd) || (b.bacs - a.bacs) || (a.date < b.date ? 1 : -1); });
        var bestJ = daysJ.slice(0, 5), worstJ = daysJ.slice(Math.max(5, daysJ.length - 5)).reverse();
        var tblJ = function (list) {
          if (!list.length) return '<p class="pr-empty">Aucun jour.</p>';
          return '<table class="pr-table"><thead><tr><th>#</th><th>Jour</th><th class="num">Cmd</th><th class="num">Bacs</th><th class="num">Km</th><th class="num">Retards</th></tr></thead><tbody>' +
            list.map(function (dj, i) { return '<tr><td>' + (i + 1) + '</td><td>' + new Date(dj.date + "T00:00:00").toLocaleDateString("fr-FR", { weekday: "short" }) + ' ' + DB.fmtDate(dj.date) + '</td><td class="num">' + DB.fmtNum(dj.cmd) + '</td><td class="num">' + DB.fmtNum(dj.bacs) + '</td><td class="num">' + DB.fmtNum(Math.round(dj.km)) + '</td><td class="num">' + DB.fmtNum(dj.retards) + ' (' + dj.taux.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + ' %)</td></tr>'; }).join("") + '</tbody></table>';
        };
        html += '<div class="pr-avoid"><p style="font-size:12px;font-weight:700;margin:14px 0 6px;">5 meilleurs et 5 pires jours <span class="pr-desc">(classés par nombre de commandes)</span></p>' +
          '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">5 meilleurs jours</div>' + tblJ(bestJ) + '</div><div class="pr-avoid"><div class="pr-sub">5 pires jours</div>' + (daysJ.length > 5 ? tblJ(worstJ) : '<p class="pr-empty">Pas assez de jours pour un classement des pires jours.</p>') + '</div></div></div>';
      }

      if (sections.primes) {
        var calc = DB.computePrimePeriode(liv.id, start, end);
        var allAdj = DB.list("primesAjustements").filter(function (a) { return a.livreurId === liv.id; })
          .slice().sort(function (a, b) { return (b.periodeDebut || "").localeCompare(a.periodeDebut || ""); });
        var historyRows = allAdj.slice(0, 8);
        html += '<p style="font-size:12px;font-weight:700;margin:14px 0 6px;">Primes (' + DB.fmtDate(start) + ' → ' + DB.fmtDate(end) + ')</p>' +
          '<div class="pr-kpis">' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Jours travaillés</div><div class="pr-kpi-value">' + DB.fmtNum(calc.nbJours) + '</div></div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Palier atteint</div><div class="pr-kpi-value" style="font-size:14px;">' + LM.escapeHtml(calc.tierLabel) + '</div></div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Prime barème</div><div class="pr-kpi-value">' + DB.fmtEUR(calc.bareme) + '</div></div>' +
            '<div class="pr-kpi"><div class="pr-kpi-label">Total (barème + ajustements)</div><div class="pr-kpi-value">' + DB.fmtEUR(calc.total) + '</div></div>' +
          '</div>' +
          (historyRows.length ?
            '<table class="pr-table"><thead><tr><th>Période</th><th>Montant</th><th>Motif</th></tr></thead><tbody>' +
              historyRows.map(function (a) {
                var periodeStr = a.periodeDebut === a.periodeFin ? DB.fmtDate(a.periodeDebut) : (DB.fmtDate(a.periodeDebut) + " → " + DB.fmtDate(a.periodeFin));
                return '<tr><td>' + periodeStr + '</td><td>' + (a.montant > 0 ? "+" : "") + DB.fmtEUR(a.montant) + '</td><td>' + (a.motif ? LM.escapeHtml(a.motif) : "—") + '</td></tr>';
              }).join("") +
            '</tbody></table>' +
            (allAdj.length > historyRows.length ? '<p class="pr-desc">Affichage limité aux 8 ajustements les plus récents (sur ' + allAdj.length + ').</p>' : '')
            : '<p class="pr-empty">Aucun ajustement manuel enregistré pour ce livreur.</p>');
      }

      if (sections.vehicule) {
        var veh2 = liv.vehiculeId ? DB.get("vehicules", liv.vehiculeId) : null;
        html += '<p style="font-size:12px;font-weight:700;margin:14px 0 6px;">Véhicule &amp; réparations</p>';
        if (!veh2) {
          html += '<p class="pr-empty">Aucun véhicule assigné à ce livreur.</p>';
        } else {
          var vehStatutCls = { service: "pr-badge-success", maintenance: "pr-badge-warning", hors_service: "pr-badge-danger" };
          var vehStatutLabel = (VEH_STATUTS_LOCAL[veh2.statut] || VEH_STATUTS_LOCAL.service).label;
          var tickets = DB.list("ticketsReparation").filter(function (t) { return t.materielType === "vehicule" && t.materielId === veh2.id; });
          var ouverts = tickets.filter(function (t) { return t.statut === "nouveau" || t.statut === "en_cours"; })
            .sort(function (a, b) { return (b.dateCreation || "").localeCompare(a.dateCreation || ""); });
          var recents = tickets.filter(function (t) { return t.statut === "termine"; })
            .sort(function (a, b) { return (b.dateFin || "").localeCompare(a.dateFin || ""); }).slice(0, 5);
          html += '<p style="font-size:11.5px;color:#374151;margin:0 0 10px;">' + LM.escapeHtml(veh2.plaque) + ' (' + LM.escapeHtml(veh2.type || "") + ') ' + pdfEtatBadge(vehStatutCls[veh2.statut] || "pr-badge-neutral", vehStatutLabel) + ' &nbsp;·&nbsp; Kilométrage : ' + DB.fmtNum(veh2.km) + ' &nbsp;·&nbsp; Prochain entretien : ' + (veh2.prochainEntretien ? DB.fmtDate(veh2.prochainEntretien) : "—") + (function () { var ek = DB.vehiculeEntretienKm(veh2); return ek ? ' &nbsp;·&nbsp; Entretien au km : ' + (ek.etat === "depasse" ? 'dépassé de ' + DB.fmtNum(-ek.restant) + ' km' : 'dans ' + DB.fmtNum(ek.restant) + ' km') + ' (prochain à ' + DB.fmtNum(ek.prochainKm) + ' km)' : ''; })() + '</p>';
          if (ouverts.length) {
            html += '<table class="pr-table"><thead><tr><th>Ticket ouvert</th><th>Priorité</th><th>Statut</th><th>Créé le</th></tr></thead><tbody>' +
              ouverts.map(function (t) {
                return '<tr><td>' + LM.escapeHtml(t.titre) + '</td><td><span class="pr-badge ' + (PRIORITE_CLS[t.priorite] === "badge-danger" ? "pr-badge-danger" : PRIORITE_CLS[t.priorite] === "badge-warning" ? "pr-badge-warning" : "pr-badge-info") + '">' + LM.escapeHtml(t.priorite) + '</span></td><td>' + (STATUT_TICKET_LABELS[t.statut] || t.statut) + '</td><td>' + DB.fmtDate(t.dateCreation) + '</td></tr>';
              }).join("") +
            '</tbody></table>';
          }
          if (recents.length) {
            html += '<table class="pr-table" style="margin-top:8px;"><thead><tr><th>Réparation terminée</th><th>Terminé le</th><th>Coût</th></tr></thead><tbody>' +
              recents.map(function (t) {
                return '<tr><td>' + LM.escapeHtml(t.titre) + '</td><td>' + DB.fmtDate(t.dateFin) + '</td><td>' + (t.cout !== "" && t.cout !== undefined && t.cout !== null ? DB.fmtEUR(t.cout) : "—") + '</td></tr>';
              }).join("") +
            '</tbody></table>';
          }
          if (!ouverts.length && !recents.length) html += '<p class="pr-empty">Aucun historique de réparation pour ce véhicule.</p>';
        }
      }

      if (sections.journal) {
        var sortedRows = rows.slice().sort(function (a, b) { return a.date.localeCompare(b.date); });
        html += '<p style="font-size:12px;font-weight:700;margin:14px 0 6px;">Journal des livraisons (' + sortedRows.length + ')</p>';
        if (!sortedRows.length) {
          html += '<p class="pr-empty">Aucune livraison sur cette période.</p>';
        } else {
          html += '<table class="pr-table"><thead><tr><th>Date</th><th>Entrepôt</th><th class="num">Livr.</th><th class="num">Bacs</th><th class="num">Km</th><th class="num">Avance</th><th class="num">À l\'heure</th><th>Retard</th><th>Clients en retard</th></tr></thead><tbody>' +
            sortedRows.map(function (r) {
              var entLabel = r.entrepotId ? (DB.entrepotNom(r.entrepotId) || r.entrepotNom || "Entrepôt inconnu") : (r.entrepotNom || "Non renseigné");
              var ret = DB.retardPourLivraison(r.id);
              var n = ret ? (Number(ret.nbLivraisonsRetard) || 0) : 0;
              return '<tr><td>' + DB.fmtDate(r.date) + '</td><td>' + LM.escapeHtml(entLabel) + '</td><td class="num">' + DB.fmtNum(r.nbLivraisons) + '</td><td class="num">' + DB.fmtNum(r.nbBacs) + '</td><td class="num">' + DB.fmtNum(r.km) + '</td><td class="num">' + (r.nbEnAvance != null && r.nbEnAvance !== "" ? DB.fmtNum(r.nbEnAvance) : "—") + '</td><td class="num">' + (r.nbALHeure != null && r.nbALHeure !== "" ? DB.fmtNum(r.nbALHeure) : "—") + '</td><td>' + (n > 0 ? pdfEtatBadge("pr-badge-warning", n + " en retard") : '<span class="pr-desc">Aucun</span>') + '</td><td>' + (ret && ret.clients && ret.clients.length && n > 0 ? ret.clients.map(function (c) { var bits = []; if (c.tempsRetard != null && c.tempsRetard !== "") bits.push(c.tempsRetard + " min"); if (c.temporaliteBadge) bits.push("badge : " + (DB.listeLabel("temporalitesBadge", c.temporaliteBadge) || "valeur supprimée").toLowerCase()); var js = (c.justifications || []).map(function (k) { return DB.listeLabel("motifsRetard", k) || ""; }).filter(Boolean); if (js.length) bits.push(js.join(", ")); return '<div>' + LM.escapeHtml(DB.clientNom(c.clientId) || "Client supprimé") + (bits.length ? ' <span class="pr-desc">' + LM.escapeHtml(bits.join(" · ")) + '</span>' : '') + '</div>'; }).join("") : '<span class="pr-desc">—</span>') + '</td></tr>';
            }).join("") +
          '</tbody></table>';
        }
      }

      html += '</div>';
      return html;
    }).join("");

    LM.printReport("Fiche de performance livreur", body, { subtitle: subtitle });
  }

  function kpi(iconName, label, value, extraHtml) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div>' + (extraHtml || "") + '</div>';
  }
})();

/* ==== js/annexes.js ==== */
/*! annexes.js - Page Annexes : listes de référence personnalisables (catégories, types, parties de contrôle...) */
(function () {
  "use strict";

  App.registerPage("annexes", {
    title: "Annexes",
    subtitle: "Listes de référence personnalisables",
    render: render
  });

  function render(content) {
    content.innerHTML =
      '<div class="card" style="margin-bottom:18px;">' +
        '<div class="card-header" style="margin-top:0;"><div><h2>Listes de référence</h2>' +
          '<p>Personnalisez ici les listes utilisées dans les formulaires de l\'application. Modifiez un libellé directement dans son champ, ou ajoutez de nouvelles entrées pour être plus précis — par exemple des catégories dédiées à des pièces mécaniques spécifiques.</p>' +
        '</div></div>' +
      '</div>' +
      '<div class="grid grid-3" id="annexesGrid" style="align-items:start;"></div>';

    var grid = document.getElementById("annexesGrid");

    var LISTES = [
      {
        name: "categoriesMateriel", title: "Catégories de matériel",
        subtitle: "Utilisées dans Matériel > Autre matériel pour classer bacs, chariots, scanners, pièces mécaniques…",
        usage: function (key) { return DB.list("materiels").filter(function (m) { return m.categorie === key; }).length; },
        usageLabel: "matériel(s)"
      },
      {
        name: "typesVehicule", title: "Types de véhicule",
        subtitle: "Utilisés dans Matériel > Véhicules pour qualifier chaque véhicule du parc.",
        usage: function (key) { return DB.list("vehicules").filter(function (v) { return v.type === key; }).length; },
        usageLabel: "véhicule(s)"
      },
      {
        name: "partiesControle", title: "Parties contrôlées (contrôle véhicule)",
        subtitle: "Proposées dans Réparations lors de la création d'un contrôle général de véhicule (freins, direction, structure…).",
        usage: function (key) {
          return DB.list("ticketsReparation").filter(function (t) {
            return (t.checklist || []).some(function (c) { return c.key === key; });
          }).length;
        },
        usageLabel: "contrôle(s)"
      },
      {
        name: "motifsRetard", title: "Justificatifs de retard",
        subtitle: "Proposés dans Retards lors de la saisie d'un retard, pour chaque client concerné (jusqu'à 3 justificatifs par client).",
        usage: function (key) {
          return DB.list("retards").filter(function (r) {
            return (r.clients || []).some(function (c) { return (c.justifications || []).indexOf(key) !== -1; });
          }).length;
        },
        usageLabel: "retard(s)"
      },
      {
        name: "temporalitesBadge", title: "Temporalité pour badger",
        subtitle: "Proposée dans Retards (cadre « Temporalité pour badger » de chaque client en retard) : le livreur a-t-il badgé avant, pendant ou après le créneau ?",
        usage: function (key) {
          return DB.list("retards").filter(function (r) {
            return (r.clients || []).some(function (c) { return c.temporaliteBadge === key; });
          }).length;
        },
        usageLabel: "retard(s)"
      }
    ];

    LISTES.forEach(function (def) { renderListeCard(grid, def); });

    // Types d'absence (page Planning) : une carte à part car chaque entrée porte une couleur en
    // plus de son libellé, reprise sur la grille du planning et le récapitulatif "Effectif du jour".
    renderTypesAbsenceCard(grid);
  }

  function renderListeCard(container, def) {
    var box = document.createElement("div");
    box.className = "card";
    container.appendChild(box);
    paint();

    function paint() {
      var items = DB.listeItems(def.name);
      box.innerHTML =
        '<div class="card-header" style="margin-top:0;"><div><h3>' + LM.escapeHtml(def.title) + '</h3><p class="text-sm">' + LM.escapeHtml(def.subtitle) + '</p></div></div>' +
        '<div class="flex" style="flex-direction:column;gap:8px;margin-bottom:14px;" id="rows-' + def.name + '"></div>' +
        '<div class="form-row" style="align-items:flex-end;margin-bottom:0;">' +
          '<div class="field mb-0" style="flex:1;"><label>Nouvelle entrée</label><input type="text" class="new-item-input" placeholder="ex : Pièces de freinage" /></div>' +
          '<div class="field mb-0"><button type="button" class="btn btn-secondary btn-sm add-item-btn">' + LM.icon("plus") + ' Ajouter</button></div>' +
        '</div>';

      var rowsWrap = box.querySelector("#rows-" + def.name);
      rowsWrap.innerHTML = items.length ? items.map(function (it) {
        return '<div class="flex gap-8" style="align-items:center;">' +
          '<input type="text" class="table-input li-label-input" value="' + LM.escapeHtml(it.label) + '" data-key="' + it.key + '" style="flex:1;" />' +
          '<button type="button" class="btn btn-ghost btn-sm btn-icon" data-del="' + it.key + '" title="Supprimer cette entrée">' + LM.icon("trash") + '</button>' +
        '</div>';
      }).join("") : '<p class="text-sm text-faint" style="margin:0;">Aucune entrée pour le moment.</p>';

      rowsWrap.querySelectorAll(".li-label-input").forEach(function (inp) {
        inp.addEventListener("change", function () {
          var key = inp.getAttribute("data-key");
          var val = inp.value.trim();
          if (!val) { LM.toast("Le libellé ne peut pas être vide.", "danger"); paint(); return; }
          DB.updateListeItem(def.name, key, val);
          LM.toast("Entrée mise à jour.", "success");
        });
      });

      rowsWrap.querySelectorAll("[data-del]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var key = btn.getAttribute("data-del");
          var item = items.find(function (i) { return i.key === key; });
          if (!item) return;
          var count = def.usage ? def.usage(key) : 0;
          var msg = "Supprimer l'entrée <strong>" + LM.escapeHtml(item.label) + "</strong> ?" +
            (count ? " " + count + " " + def.usageLabel + " l'utilisent actuellement : ils conserveront leur valeur enregistrée, mais elle n'apparaîtra plus dans cette liste." : "");
          LM.confirmDialog(msg, function () {
            DB.removeListeItem(def.name, key);
            LM.toast("Entrée supprimée.", "success");
            paint();
          });
        });
      });

      var addBtn = box.querySelector(".add-item-btn");
      var addInput = box.querySelector(".new-item-input");
      function doAdd() {
        var val = addInput.value.trim();
        if (!val) { LM.toast("Saisissez un libellé avant d'ajouter.", "danger"); return; }
        var dup = items.some(function (i) { return DB.normalizeStr(i.label) === DB.normalizeStr(val); });
        if (dup) { LM.toast("Cette entrée existe déjà dans la liste.", "danger"); return; }
        DB.addListeItem(def.name, val);
        LM.toast("Entrée ajoutée.", "success");
        paint();
      }
      addBtn.addEventListener("click", doAdd);
      addInput.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); doAdd(); } });
    }
  }

  // ------------------------------------------------------------------
  // Carte "Types d'absence" (page Planning) : variante de renderListeCard où chaque entrée porte
  // en plus une couleur (hex), reprise sur la grille du planning et le récapitulatif "Effectif
  // du jour" pour repérer chaque type d'un coup d'œil. Les types "Travail" et "Repos" ne sont pas
  // gérés ici : ce sont des jours travaillés/de repos fixes, pas des motifs d'absence.
  var TYPES_ABSENCE_PALETTE = ["#2f7bd6", "#14b8a6", "#d64545", "#d68a13", "#3454d1", "#9333ea", "#0d9488", "#db2777", "#65a30d", "#ea580c"];

  function renderTypesAbsenceCard(container) {
    var box = document.createElement("div");
    box.className = "card";
    container.appendChild(box);
    paint();

    function usage(key) {
      var n = DB.list("planningEntrees").filter(function (e) { return e.type === key; }).length;
      n += DB.list("demandesAbsence").filter(function (d) { return d.type === key; }).length;
      return n;
    }

    function paint() {
      var items = DB.listeItems("typesAbsence");
      box.innerHTML =
        '<div class="card-header" style="margin-top:0;"><div><h3>Types d\'absence</h3><p class="text-sm">Proposés dans Planning (case du planning et « Nouvelle demande »), avec une couleur personnalisable pour chaque type.</p></div></div>' +
        '<div class="flex" style="flex-direction:column;gap:8px;margin-bottom:14px;" id="rows-typesAbsence"></div>' +
        '<div class="form-row" style="align-items:flex-end;margin-bottom:0;">' +
          '<div class="field mb-0"><label>Couleur</label><input type="color" id="newTypeAbsenceColor" value="' + TYPES_ABSENCE_PALETTE[items.length % TYPES_ABSENCE_PALETTE.length] + '" /></div>' +
          '<div class="field mb-0" style="flex:1;"><label>Nouvelle entrée</label><input type="text" class="new-item-input" placeholder="ex : Congé sans solde" /></div>' +
          '<div class="field mb-0"><button type="button" class="btn btn-secondary btn-sm add-item-btn">' + LM.icon("plus") + ' Ajouter</button></div>' +
        '</div>';

      var rowsWrap = box.querySelector("#rows-typesAbsence");
      rowsWrap.innerHTML = items.length ? items.map(function (it) {
        return '<div class="flex gap-8" style="align-items:center;">' +
          '<input type="color" class="li-color-input" value="' + (it.color || "#3454d1") + '" data-key="' + it.key + '" title="Couleur" />' +
          '<input type="text" class="table-input li-label-input" value="' + LM.escapeHtml(it.label) + '" data-key="' + it.key + '" style="flex:1;" />' +
          '<button type="button" class="btn btn-ghost btn-sm btn-icon" data-del="' + it.key + '" title="Supprimer cette entrée">' + LM.icon("trash") + '</button>' +
        '</div>';
      }).join("") : '<p class="text-sm text-faint" style="margin:0;">Aucune entrée pour le moment.</p>';

      rowsWrap.querySelectorAll(".li-label-input").forEach(function (inp) {
        inp.addEventListener("change", function () {
          var key = inp.getAttribute("data-key");
          var val = inp.value.trim();
          if (!val) { LM.toast("Le libellé ne peut pas être vide.", "danger"); paint(); return; }
          DB.updateListeItem("typesAbsence", key, val);
          LM.toast("Entrée mise à jour.", "success");
        });
      });
      rowsWrap.querySelectorAll(".li-color-input").forEach(function (inp) {
        inp.addEventListener("change", function () {
          var key = inp.getAttribute("data-key");
          DB.setListeItemColor("typesAbsence", key, inp.value);
          LM.toast("Couleur mise à jour.", "success");
        });
      });

      rowsWrap.querySelectorAll("[data-del]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var key = btn.getAttribute("data-del");
          var item = items.find(function (i) { return i.key === key; });
          if (!item) return;
          var count = usage(key);
          var msg = "Supprimer le type <strong>" + LM.escapeHtml(item.label) + "</strong> ?" +
            (count ? " " + count + " case(s)/demande(s) de planning l'utilisent actuellement : elles conserveront leur valeur enregistrée, mais elle n'apparaîtra plus dans cette liste (affichage générique)." : "");
          LM.confirmDialog(msg, function () {
            DB.removeListeItem("typesAbsence", key);
            LM.toast("Entrée supprimée.", "success");
            paint();
          });
        });
      });

      var addBtn = box.querySelector(".add-item-btn");
      var addInput = box.querySelector(".new-item-input");
      var addColorInput = box.querySelector("#newTypeAbsenceColor");
      function doAdd() {
        var val = addInput.value.trim();
        if (!val) { LM.toast("Saisissez un libellé avant d'ajouter.", "danger"); return; }
        var dup = items.some(function (i) { return DB.normalizeStr(i.label) === DB.normalizeStr(val); });
        if (dup) { LM.toast("Cette entrée existe déjà dans la liste.", "danger"); return; }
        DB.addListeItem("typesAbsence", val, { color: addColorInput.value });
        LM.toast("Entrée ajoutée.", "success");
        paint();
      }
      addBtn.addEventListener("click", doAdd);
      addInput.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); doAdd(); } });
    }
  }
})();

/* ==== js/planning.js ==== */
/*! planning.js - Planning hebdomadaire des livreurs : grille travail/congés/absences, historique
    des demandes et réglages par défaut (horaires, pause, dimanche travaillé). */
(function () {
  "use strict";

  // Types de journée : "Travail" et "Repos" sont fixes (jours travaillés/de repos, pas des
  // absences). Tous les autres types (CP, RTT, arrêt maladie, absence injustifiée, jour férié,
  // et toute entrée ajoutée par l'utilisateur) sont une liste de référence personnalisable
  // depuis la page Annexes (DB.listeItems("typesAbsence")), chacun avec sa propre couleur (hex)
  // reprise sur la grille du planning et le récapitulatif "Effectif du jour".
  var FIXED_TYPES = {
    travail: { label: "Travail", short: "Travail", cls: "pln-travail", badgeCls: "badge-success" },
    repos: { label: "Repos", short: "Repos", cls: "pln-repos", badgeCls: "badge-muted" }
  };
  var FALLBACK_COLOR = "#9aa1b1"; // gris "text-faint", pour un type d'absence supprimé depuis Annexes

  function absenceTypes() { return DB.listeItems("typesAbsence"); }
  // Tous les types utilisables dans le sélecteur "Type de journée" de la grille (travail/repos +
  // absences), et la seule liste des motifs d'absence (utilisée par "Nouvelle demande").
  function allTypeKeys() { return ["travail", "repos"].concat(absenceTypes().map(function (i) { return i.key; })); }
  function motifTypeKeys() { return absenceTypes().map(function (i) { return i.key; }); }

  // Définition d'affichage d'un type de journée, quelle que soit son origine (fixe ou liste de
  // référence) : { label, short, color } — color est absent (undefined) pour travail/repos, qui
  // gardent leurs classes CSS dédiées plutôt qu'une couleur personnalisable.
  function dayTypeDef(key) {
    if (FIXED_TYPES[key]) return FIXED_TYPES[key];
    var item = absenceTypes().filter(function (i) { return i.key === key; })[0];
    if (item) return { label: item.label, short: item.label, color: item.color || FALLBACK_COLOR };
    return { label: "Type supprimé", short: "?", color: FALLBACK_COLOR };
  }

  // Couleur -> fond teinté (alpha) utilisé en style inline pour les cases/puces d'un type
  // d'absence personnalisé (pas de classe CSS dédiée possible, la couleur étant arbitraire).
  function hexToRgb(hex) {
    var h = (hex || "").replace("#", "");
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var num = parseInt(h, 16);
    if (isNaN(num) || h.length !== 6) return { r: 154, g: 161, b: 177 }; // FALLBACK_COLOR
    return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
  }
  function colorTint(hex, alpha) {
    var rgb = hexToRgb(hex);
    return "rgba(" + rgb.r + "," + rgb.g + "," + rgb.b + "," + alpha + ")";
  }
  // Badge coloré générique pour un type (fixe = classe CSS existante, personnalisé = style
  // inline à partir de sa couleur) — utilisé partout où un type de demande est affiché en badge.
  function typeBadgeHtml(key) {
    var def = dayTypeDef(key);
    if (FIXED_TYPES[key]) return '<span class="badge ' + FIXED_TYPES[key].badgeCls + '">' + LM.escapeHtml(def.label) + '</span>';
    return '<span class="badge" style="background:' + colorTint(def.color, 0.16) + ';color:' + LM.escapeHtml(def.color) + ';">' + LM.escapeHtml(def.label) + '</span>';
  }

  var JOURS_SEMAINE = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

  var activeTab = "planning";
  var currentWeekStart = mondayOf(DB.todayISO());
  var planningFilters = { entrepot: "" };
  var planUndo = null; // dernière opération de glisser-déposer annulable : { message, restore: [...] }
  var histFilters = { q: "", type: "" };

  App.registerPage("planning", { title: "Planning", subtitle: "Planning hebdomadaire, demandes d'absence et réglages", render: render });

  function render(content) {
    // Une autre page (ex : contrôle des imports de la page Analyse) peut demander à ouvrir le
    // planning directement sur la semaine d'une date donnée ; on lit puis on efface la demande.
    if (App.pendingPlanningFocus) {
      currentWeekStart = mondayOf(App.pendingPlanningFocus);
      activeTab = "planning";
      App.pendingPlanningFocus = null;
    }
    content.innerHTML =
      '<div class="card">' +
        '<div class="tabs">' +
          '<button class="tab-btn' + (activeTab === "planning" ? " active" : "") + '" data-tab="planning">Planning</button>' +
          '<button class="tab-btn' + (activeTab === "historique" ? " active" : "") + '" data-tab="historique">Historique des demandes</button>' +
          '<button class="tab-btn' + (activeTab === "reglages" ? " active" : "") + '" data-tab="reglages">Paramètres planning</button>' +
        '</div>' +
        '<div id="tabPlanning" class="tab-panel' + (activeTab === "planning" ? " active" : "") + '"></div>' +
        '<div id="tabHistorique" class="tab-panel' + (activeTab === "historique" ? " active" : "") + '"></div>' +
        '<div id="tabReglages" class="tab-panel' + (activeTab === "reglages" ? " active" : "") + '"></div>' +
      '</div>';

    content.querySelectorAll("[data-tab]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        activeTab = btn.getAttribute("data-tab");
        render(content);
      });
    });

    if (activeTab === "planning") renderPlanningTab(document.getElementById("tabPlanning"));
    else if (activeTab === "historique") renderHistoriqueTab(document.getElementById("tabHistorique"));
    else renderReglagesTab(document.getElementById("tabReglages"));
  }

  // ------------------------------------------------------------------
  // Utilitaires de dates ISO "YYYY-MM-DD" (même convention que le reste de l'application).
  // Semaine du lundi au dimanche.
  //
  // Important : on reconstruit la chaîne "YYYY-MM-DD" à partir des composants LOCAUX du Date
  // (getFullYear/getMonth/getDate), jamais via toISOString(). new Date(iso + "T00:00:00") crée
  // un instant à minuit en heure LOCALE ; toISOString() le reconvertit en UTC, ce qui décale le
  // résultat d'un jour dans tout fuseau en avance sur UTC (la France, par exemple, en UTC+1 ou
  // +2). Le symptôme observé : "Semaine actuelle"/"Semaine suivante"/"Semaine précédente"
  // affichaient des dates décalées et dérivaient encore un peu plus à chaque clic, et
  // addDaysIso(iso, 1) pouvait même renvoyer exactement la même date qu'en entrée (le +1 jour
  // de setDate étant annulé par le -1 jour de la conversion UTC), ce qui bloquait toute boucle
  // day += 1 jour — dont celle du bouton "Ajouter la période" pour les demandes d'absence.
  function toIsoLocal(d) {
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }
  function mondayOf(iso) {
    var d = new Date(iso + "T00:00:00");
    var day = d.getDay();
    var diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
    return toIsoLocal(d);
  }
  function addDaysIso(iso, n) {
    var d = new Date(iso + "T00:00:00");
    d.setDate(d.getDate() + n);
    return toIsoLocal(d);
  }
  function weekDates(startIso) {
    var arr = [];
    for (var i = 0; i < 7; i++) arr.push(addDaysIso(startIso, i));
    return arr;
  }
  function fmtDayShort(iso) {
    var d = new Date(iso + "T00:00:00");
    return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
  }
  // Regroupe une liste de dates ISO en plages consécutives pour un affichage compact
  // (ex : ["2026-08-10","2026-08-11","2026-08-12"] -> "10/08/2026 → 12/08/2026 (3 j)").
  function formatJoursCompact(jours) {
    if (!Array.isArray(jours) || !jours.length) return "—";
    var sorted = jours.slice().sort();
    var ranges = [];
    var rangeStart = sorted[0], prev = sorted[0];
    for (var i = 1; i <= sorted.length; i++) {
      var cur = sorted[i];
      if (cur && addDaysIso(prev, 1) === cur) { prev = cur; continue; }
      ranges.push(rangeStart === prev ? DB.fmtDate(rangeStart) : DB.fmtDate(rangeStart) + " → " + DB.fmtDate(prev));
      rangeStart = cur; prev = cur;
    }
    return ranges.join(", ") + ' <span class="text-faint">(' + sorted.length + ' j)</span>';
  }

  // ------------------------------------------------------------------
  // Onglet Planning : grille hebdomadaire (jours en colonnes, livreurs en lignes)
  // ------------------------------------------------------------------
  function renderPlanningTab(panel) {
    var entrepots = DB.list("entrepots");
    var dates = weekDates(currentWeekStart);
    var weekEnd = dates[6];
    var todayIso = DB.todayISO();

    // Date d'embauche : un livreur n'apparaît pas dans une semaine entièrement antérieure à son
    // embauche (il est compté dans "nonEmbauches" pour l'indiquer sous la grille), et ses jours
    // antérieurs à l'embauche, dans une semaine où il est embauché en cours de route, sont
    // grisés et non modifiables (voir planningCellHtml).
    var nonEmbauches = 0;
    var livreurs = DB.list("livreurs").filter(function (l) {
      if (l.statut === "inactif") return false;
      if (planningFilters.entrepot && !DB.livreurAEntrepot(l, planningFilters.entrepot)) return false;
      if (l.dateEmbauche && l.dateEmbauche > weekEnd) { nonEmbauches++; return false; }
      return true;
    }).sort(function (a, b) { return DB.livreurNomComplet(a).localeCompare(DB.livreurNomComplet(b)); });

    var totalCells = 0;
    livreurs.forEach(function (l) {
      dates.forEach(function (dt) { if (DB.livreurEmbaucheLe(l, dt)) totalCells++; });
    });
    var travailCount = 0, absCount = 0, filled = 0;
    livreurs.forEach(function (l) {
      dates.forEach(function (dt) {
        if (!DB.livreurEmbaucheLe(l, dt)) return;
        var e = DB.planningEntreeFor(l.id, dt);
        if (!e) return;
        filled++;
        if (e.type === "travail") travailCount++;
        else if (e.type !== "repos") absCount++;
      });
    });
    var couverture = totalCells ? Math.round((filled / totalCells) * 100) : 0;

    // Contrôles : effectif minimum par entrepôt, jours consécutifs et repos quotidien.
    var shortByDay = {};
    dates.forEach(function (d) {
      var sh = DB.planningSousEffectif(d).filter(function (x) { return !planningFilters.entrepot || x.entrepotId === planningFilters.entrepot; });
      if (sh.length) shortByDay[d] = sh;
    });
    var alertes = DB.planningAlertes(currentWeekStart, weekEnd);
    var shownIds = {}; livreurs.forEach(function (l) { shownIds[l.id] = true; });
    var warnCells = {};
    var consecParLivreur = {};
    alertes.consecutifs.filter(function (a) { return shownIds[a.livreurId]; }).forEach(function (a) {
      warnCells[a.livreurId + "|" + a.date] = a.run + " jours travaillés consécutifs (maximum " + DB.getPlanningReglages().maxJoursConsecutifs + ")";
      var c = consecParLivreur[a.livreurId] = consecParLivreur[a.livreurId] || { debut: a.debut, fin: a.date, run: a.run };
      c.fin = a.date; c.run = a.run;
    });
    var reposAlertes = alertes.reposInsuffisant.filter(function (a) { return shownIds[a.livreurId]; });
    reposAlertes.forEach(function (a) {
      warnCells[a.livreurId + "|" + a.date] = (warnCells[a.livreurId + "|" + a.date] ? warnCells[a.livreurId + "|" + a.date] + " · " : "") + "Seulement " + a.heures + " h de repos depuis la veille (minimum " + DB.getPlanningReglages().reposMinHeures + " h)";
    });
    var alertItems = [];
    var shortGroups = {};
    Object.keys(shortByDay).sort().forEach(function (d) {
      shortByDay[d].forEach(function (x) {
        var g = shortGroups[x.entrepotId] = shortGroups[x.entrepotId] || { nom: x.nom, min: x.min, days: [] };
        g.days.push(JOURS_SEMAINE[dates.indexOf(d)].slice(0, 3) + ' ' + fmtDayShort(d) + ' (' + x.present + ')');
      });
    });
    Object.keys(shortGroups).forEach(function (id) {
      var g = shortGroups[id];
      alertItems.push('<li><span class="badge badge-danger">Effectif</span> <strong>' + LM.escapeHtml(g.nom) + '</strong> — moins de ' + g.min + ' livreur' + (g.min > 1 ? "s" : "") + ' présent' + (g.min > 1 ? "s" : "") + ' : ' + g.days.join(', ') + '</li>');
    });
    Object.keys(consecParLivreur).forEach(function (id) {
      var c = consecParLivreur[id];
      alertItems.push('<li><span class="badge badge-warning">Repos</span> <strong>' + LM.escapeHtml(DB.livreurNom(id) || "") + '</strong> — ' + c.run + ' jours travaillés d\'affilée (du ' + DB.fmtDate(c.debut) + ' au ' + DB.fmtDate(c.fin) + ')</li>');
    });
    DB.congesDepasses(new Date(currentWeekStart + "T12:00:00").getFullYear()).filter(function (x) { return shownIds[x.livreur.id]; }).forEach(function (x) {
      alertItems.push('<li><span class="badge badge-warning">Congés</span> <strong>' + LM.escapeHtml(DB.livreurNomComplet(x.livreur)) + '</strong> — ' + x.pris + ' jour(s) de ' + x.type.toUpperCase() + ' posés pour un droit de ' + x.droit + ' (' + x.exces + ' de trop)</li>');
    });
    reposAlertes.forEach(function (a) {
      alertItems.push('<li><span class="badge badge-warning">Repos</span> <strong>' + LM.escapeHtml(DB.livreurNom(a.livreurId) || "") + '</strong> — ' + a.heures + ' h de repos avant le ' + DB.fmtDate(a.date) + ' (minimum ' + DB.getPlanningReglages().reposMinHeures + ' h)</li>');
    });

    panel.innerHTML =
      '<div class="grid grid-4" style="margin-top:14px;margin-bottom:18px;">' +
        kpi("livreur", "Livreurs planifiés", DB.fmtNum(livreurs.length)) +
        kpi("check", "Jours travail (semaine)", DB.fmtNum(travailCount)) +
        kpi("alert", "Jours absence / congé", DB.fmtNum(absCount)) +
        kpi("calendar", "Taux de couverture", couverture + "%") +
      '</div>' +
      '<div class="form-row" style="margin-bottom:6px;align-items:flex-end;">' +
        '<div class="field mb-0"><label>Entrepôt</label><select id="plnEnt"><option value="">Tous les entrepôts</option>' +
          entrepots.map(function (e) { return '<option value="' + e.id + '"' + (e.id === planningFilters.entrepot ? " selected" : "") + '>' + LM.escapeHtml(e.nom) + '</option>'; }).join("") +
        '</select></div>' +
        '<div class="field mb-0" style="margin-left:auto;display:flex;gap:8px;">' +
          '<button class="btn btn-secondary" id="btnExportPlanningXlsx">' + LM.icon("download") + ' Exporter en Excel</button>' +
          '<button class="btn btn-secondary" id="btnCopyWeek" title="Reprend le planning de la semaine précédente (sans écraser les cases déjà remplies)">' + LM.icon("copy") + ' Copier la semaine précédente</button>' +
          '<button class="btn btn-pdf" id="btnExportPlanningPdf">' + LM.icon("file") + ' Exporter en PDF</button>' +
          '<button class="btn btn-wand" id="btnProposerPlanning">' + LM.icon("wand") + ' Proposer planning</button>' +
        '</div>' +
      '</div>' +
      '<div class="week-nav">' +
        '<button class="btn btn-secondary btn-sm btn-icon" id="btnPrevWeek" title="Semaine précédente">' + LM.icon("chevronLeft") + '</button>' +
        '<button class="btn btn-secondary btn-sm" id="btnThisWeek">Cette semaine</button>' +
        '<span class="week-nav-label">Semaine du ' + DB.fmtDate(currentWeekStart) + ' au ' + DB.fmtDate(weekEnd) + '</span>' +
        '<button class="btn btn-secondary btn-sm btn-icon" id="btnNextWeek" title="Semaine suivante">' + LM.icon("chevronRight") + '</button>' +
      '</div>' +
      (planUndo ? '<div class="pln-undo" id="plnUndo"><span>' + LM.escapeHtml(planUndo.message) + '</span><button type="button" class="btn btn-secondary btn-sm" id="btnPlnUndo">Annuler</button><button type="button" class="btn btn-ghost btn-sm btn-icon" id="btnPlnUndoClose" title="Fermer">' + LM.icon("close") + '</button></div>' : '') +
      (alertItems.length ? '<div class="pln-alerts"><div class="pln-alerts-title">' + LM.icon("alert") + ' ' + alertItems.length + ' point' + (alertItems.length > 1 ? "s" : "") + ' d\'attention cette semaine</div><ul>' + alertItems.join("") + '</ul></div>' : '') +
      '<div class="planning-scroll"><table class="planning-table">' +
        '<thead>' +
          '<tr><th class="planning-livreur-col">Livreur</th>' +
            dates.map(function (d, i) {
              return '<th' + (d === todayIso ? ' class="pln-today"' : '') + '>' + JOURS_SEMAINE[i] + '<br>' + fmtDayShort(d) + '</th>';
            }).join("") +
          '</tr>' +
          '<tr class="planning-summary-row" id="summaryRow"></tr>' +
        '</thead>' +
        '<tbody id="planningBody"></tbody>' +
      '</table></div>' +
      (nonEmbauches > 0 ?
        '<p class="planning-hire-note">' + LM.icon("calendar") + '<span><strong>' + nonEmbauches + ' livreur' + (nonEmbauches > 1 ? "s" : "") + ' non affiché' + (nonEmbauches > 1 ? "s" : "") + '</strong> : ' + (nonEmbauches > 1 ? "leur date d\'embauche est" : "sa date d\'embauche est") + ' postérieure à cette semaine.</span></p>' : '') +
      '<div class="planning-legend">' +
        '<span class="planning-legend-item"><span class="planning-legend-swatch sw-travail"></span>' + FIXED_TYPES.travail.label + '</span>' +
        '<span class="planning-legend-item"><span class="planning-legend-swatch sw-repos"></span>' + FIXED_TYPES.repos.label + '</span>' +
        absenceTypes().map(function (it) {
          return '<span class="planning-legend-item"><span class="planning-legend-swatch" style="background:' + LM.escapeHtml(it.color || FALLBACK_COLOR) + '"></span>' + LM.escapeHtml(it.label) + '</span>';
        }).join("") +
        '<span class="planning-legend-item"><span class="planning-legend-swatch sw-demande-marker"></span>Issu d\'une demande d\'absence <span class="text-faint">(bordure pointillée)</span></span>' +
        '<span class="planning-legend-item"><span class="planning-legend-swatch sw-prehire"></span>Avant l\'embauche <span class="text-faint">(non modifiable)</span></span>' +
      '</div>';

    document.getElementById("plnEnt").addEventListener("change", function (e) { planUndo = null; planningFilters.entrepot = e.target.value; renderPlanningTab(panel); });
    document.getElementById("btnPrevWeek").addEventListener("click", function () { planUndo = null; currentWeekStart = addDaysIso(currentWeekStart, -7); renderPlanningTab(panel); });
    document.getElementById("btnNextWeek").addEventListener("click", function () { planUndo = null; currentWeekStart = addDaysIso(currentWeekStart, 7); renderPlanningTab(panel); });
    document.getElementById("btnThisWeek").addEventListener("click", function () { planUndo = null; currentWeekStart = mondayOf(DB.todayISO()); renderPlanningTab(panel); });
    document.getElementById("btnProposerPlanning").addEventListener("click", openProposerPlanningModal);
    document.getElementById("btnCopyWeek").addEventListener("click", openCopyWeekModal);
    document.getElementById("btnExportPlanningXlsx").addEventListener("click", openExportXlsxModal);
    document.getElementById("btnExportPlanningPdf").addEventListener("click", openExportPlanningPdfModal);

    renderBody();
    renderSummaryRow();

    var btnUndo = document.getElementById("btnPlnUndo");
    if (btnUndo) {
      btnUndo.addEventListener("click", function () {
        var u = planUndo;
        planUndo = null;
        if (u) {
          u.restore.forEach(function (r) {
            if (r.snap) DB.bulkUpsertPlanningEntree([{ livreurId: r.livreurId, date: r.date, patch: r.snap }]);
            else DB.removePlanningEntree(r.livreurId, r.date);
          });
          DB.logHistorique("Planning", "modification", "Annulation : " + u.message);
          LM.toast("Modification annulée.", "success");
        }
        renderPlanningTab(panel);
      });
      document.getElementById("btnPlnUndoClose").addEventListener("click", function () { planUndo = null; renderPlanningTab(panel); });
    }

    // Ligne "Effectif du jour" isolée dans sa propre fonction (plutôt que calculée une seule
    // fois dans le HTML initial du thead) : on peut ainsi la rafraîchir après CHAQUE
    // modification d'une case (type, horaires...), qu'elle passe par renderBody() ou non, pour
    // qu'elle ne reste jamais périmée par rapport à la grille affichée juste en dessous.
    function renderSummaryRow() {
      var row = document.getElementById("summaryRow");
      if (!row) return;
      row.innerHTML = '<th class="planning-livreur-col psum-row-label">Effectif du jour</th>' +
        dates.map(function (d) { return daySummaryHtml(d); }).join("");
    }

    function renderBody() {
      var tbody = document.getElementById("planningBody");
      if (!livreurs.length) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="8">Aucun livreur ne correspond aux filtres.</td></tr>';
        return;
      }
      tbody.innerHTML = livreurs.map(function (l) {
        var initials = ((l.prenom || "?")[0] + (l.nom || "?")[0]).toUpperCase();
        return '<tr class="planning-row">' +
          '<td class="planning-livreur-col" data-livreur="' + l.id + '" title="Voir le récapitulatif de ' + LM.escapeHtml(DB.livreurNomComplet(l)) + '"><div class="flex gap-10" style="align-items:center;"><span class="avatar">' + initials + '</span><div class="pln-liv-info"><strong>' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</strong>' + livreurPillsHtml(l) + '</div></div></td>' +
          dates.map(function (d) { return planningCellHtml(l, d); }).join("") +
        '</tr>';
      }).join("");

      tbody.querySelectorAll("[data-cell]").forEach(function (td) {
        td.addEventListener("click", function () {
          if (dndSuppressClick) return; // fin d'un glisser-déposer : ne pas ouvrir la fiche de la case
          var parts = td.getAttribute("data-cell").split("|");
          openDayForm(DB.get("livreurs", parts[0]), parts[1]);
        });
      });
      if (!tbody._dndReady) { tbody._dndReady = true; setupDragAndDrop(tbody); }

      tbody.querySelectorAll("[data-livreur]").forEach(function (td) {
        td.addEventListener("click", function () {
          var l = DB.get("livreurs", td.getAttribute("data-livreur"));
          if (l) openLivreurSummaryModal(l);
        });
      });
    }

    // ------------------------------------------------------------------
    // Glisser-déposer d'une case : on appuie sur une case remplie et on la fait glisser (souris :
    // dès qu'on bouge ; écran tactile : appui long). La case survolée se scinde alors en deux moitiés,
    // « Déplacer » (gauche) et « Dupliquer » (droite) : on relâche sur la moitié voulue. Dans les deux
    // cas la case cible reçoit la journée (type, horaires, pause, commentaire) : le livreur et le
    // jour sont mis à jour. « Déplacer » vide ensuite la case d'origine. Un bandeau « Annuler »
    // permet de revenir en arrière (la case cible écrasée est alors restaurée). Échap annule le geste.
    var dndSuppressClick = false;

    function setupDragAndDrop(tbody) {
      var st = null;

      function cellKey(td) { return td.getAttribute("data-cell"); }

      tbody.addEventListener("pointerdown", function (e) {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        var td = e.target.closest ? e.target.closest("td[data-cell][data-has-entry]") : null;
        if (!td) return;
        st = { td: td, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, started: false, touch: e.pointerType !== "mouse", timer: null, scrollTimer: null, hover: null, act: null, ghost: null, offX: 0, offY: 0 };
        if (st.touch) {
          st.timer = setTimeout(function () { if (st && !st.started) startDrag(); }, 350);
        }
        document.addEventListener("pointermove", onMove);
        document.addEventListener("pointerup", onUp);
        document.addEventListener("pointercancel", onCancel);
        document.addEventListener("keydown", onKey);
        document.addEventListener("contextmenu", onCtx);
        document.addEventListener("touchmove", onTouchMove, { passive: false });
      });

      function onCtx(e) { if (st && st.started) e.preventDefault(); }
      function onTouchMove(e) { if (st && st.started) e.preventDefault(); }
      function onKey(e) { if (e.key === "Escape" && st) { cleanup(true); } }

      function startDrag() {
        var rect = st.td.getBoundingClientRect();
        var ghost = document.createElement("div");
        ghost.className = "pln-ghost " + st.td.className.replace(/pln-warn|pln-drop-target|pln-drag-src/g, "");
        ghost.style.width = Math.min(rect.width, 96) + "px";
        ghost.innerHTML = st.td.innerHTML;
        document.body.appendChild(ghost);
        st.ghost = ghost;
        st.offX = -16; // la pastille flotte en bas à droite du pointeur pour ne pas masquer la case survolée
        st.offY = -16;
        st.started = true;
        st.td.classList.add("pln-drag-src");
        document.body.classList.add("pln-dragging");
        if (window.getSelection) window.getSelection().removeAllRanges();
        // Défilement automatique de la page quand le pointeur approche du haut ou du bas.
        st.scrollTimer = setInterval(function () {
          if (!st) return;
          var dy = st.lastY < 70 ? -14 : (st.lastY > window.innerHeight - 70 ? 14 : 0);
          if (dy) { window.scrollBy(0, dy); updateHover(); }
        }, 30);
        moveGhost();
        updateHover();
      }

      function moveGhost() {
        if (!st || !st.ghost) return;
        st.ghost.style.left = (st.lastX - st.offX) + "px";
        st.ghost.style.top = (st.lastY - st.offY) + "px";
      }

      function onMove(e) {
        if (!st) return;
        st.lastX = e.clientX; st.lastY = e.clientY;
        if (!st.started) {
          var dist = Math.sqrt(Math.pow(e.clientX - st.x, 2) + Math.pow(e.clientY - st.y, 2));
          if (st.touch) { if (dist > 8) cleanup(false); return; } // le doigt bouge avant l'appui long : c'est un défilement
          if (dist > 5) startDrag();
          return;
        }
        moveGhost();
        updateHover();
      }

      function clearSplit(td) {
        if (!td) return;
        td.classList.remove("pln-drop-target");
        var sp = td.querySelector(".pln-split");
        if (sp) sp.remove();
      }

      function updateHover() {
        if (!st || !st.started) return;
        var el = document.elementFromPoint(st.lastX, st.lastY);
        var td = el && el.closest ? el.closest("td[data-cell]") : null;
        if (td && !tbody.contains(td)) td = null;
        if (td === st.td) td = null;
        if (td !== st.hover) {
          clearSplit(st.hover);
          st.hover = td;
          if (td) {
            td.classList.add("pln-drop-target");
            var sp = document.createElement("div");
            sp.className = "pln-split";
            sp.innerHTML =
              '<div class="pln-split-half pln-split-move" data-act="move">' + LM.icon("move") + '<span>Déplacer</span></div>' +
              '<div class="pln-split-half pln-split-dup" data-act="dup">' + LM.icon("copy") + '<span>Dupliquer</span></div>';
            td.appendChild(sp);
          }
        }
        if (st.hover) {
          var r = st.hover.getBoundingClientRect();
          st.act = st.lastX < r.left + r.width / 2 ? "move" : "dup";
          st.hover.querySelectorAll(".pln-split-half").forEach(function (h) { h.classList.toggle("hot", h.getAttribute("data-act") === st.act); });
        } else {
          st.act = null;
        }
      }

      function onUp() {
        if (!st) return;
        var s = st;
        var wasDrag = s.started;
        var target = s.hover, act = s.act;
        var srcKey = cellKey(s.td), tgtKey = target ? cellKey(target) : null;
        cleanup(false);
        if (!wasDrag) return;
        dndSuppressClick = true;
        setTimeout(function () { dndSuppressClick = false; }, 60);
        if (tgtKey && act) performDrop(srcKey, tgtKey, act);
      }

      function onCancel() { if (st) cleanup(true); }

      function cleanup(suppress) {
        if (!st) return;
        var s = st; st = null;
        if (s.timer) clearTimeout(s.timer);
        if (s.scrollTimer) clearInterval(s.scrollTimer);
        clearSplit(s.hover);
        if (s.ghost) s.ghost.remove();
        s.td.classList.remove("pln-drag-src");
        document.body.classList.remove("pln-dragging");
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onCancel);
        document.removeEventListener("keydown", onKey);
        document.removeEventListener("contextmenu", onCtx);
        document.removeEventListener("touchmove", onTouchMove, { passive: false });
        if (suppress && s.started) {
          dndSuppressClick = true;
          setTimeout(function () { dndSuppressClick = false; }, 60);
        }
      }

      function snapOf(e) {
        return e ? { type: e.type, heureDebut: e.heureDebut || "", heureFin: e.heureFin || "", pauseDuree: e.pauseDuree || 0, commentaire: e.commentaire || "", fromDemande: !!e.fromDemande } : null;
      }

      function performDrop(srcKey, tgtKey, act) {
        var sp = srcKey.split("|"), tp = tgtKey.split("|");
        var src = DB.planningEntreeFor(sp[0], sp[1]);
        if (!src) return;
        var tgtLiv = DB.get("livreurs", tp[0]), srcLiv = DB.get("livreurs", sp[0]);
        if (!tgtLiv || !srcLiv) return;
        if (!DB.livreurEmbaucheLe(tgtLiv, tp[1])) { LM.toast("Ce livreur n'est pas encore embauché à cette date.", "danger"); return; }
        var srcSnap = snapOf(src), tgtSnap = snapOf(DB.planningEntreeFor(tp[0], tp[1]));
        // La journée copiée devient une saisie manuelle : plus de lien avec une demande d'absence.
        var patch = { type: srcSnap.type, heureDebut: srcSnap.heureDebut, heureFin: srcSnap.heureFin, pauseDuree: srcSnap.pauseDuree, commentaire: srcSnap.commentaire, fromDemande: false };
        var res = DB.bulkUpsertPlanningEntree([{ livreurId: tp[0], date: tp[1], patch: patch }]);
        if (!res.saved) { LM.toast("Enregistrement impossible (espace de stockage local insuffisant).", "danger"); return; }
        if (act === "move") DB.removePlanningEntree(sp[0], sp[1]);
        var label = dayTypeDef(srcSnap.type).label;
        var from = DB.livreurNomComplet(srcLiv) + " (" + DB.fmtDate(sp[1]) + ")";
        var to = DB.livreurNomComplet(tgtLiv) + " (" + DB.fmtDate(tp[1]) + ")";
        var message = (act === "move" ? "Journée « " + label + " » déplacée de " : "Journée « " + label + " » dupliquée de ") + from + " vers " + to + (tgtSnap ? " — l'ancienne case a été remplacée" : "");
        planUndo = {
          message: message,
          restore: act === "move"
            ? [{ livreurId: tp[0], date: tp[1], snap: tgtSnap }, { livreurId: sp[0], date: sp[1], snap: srcSnap }]
            : [{ livreurId: tp[0], date: tp[1], snap: tgtSnap }]
        };
        DB.logHistorique("Planning", "modification", message);
        LM.toast(act === "move" ? "Journée déplacée." : "Journée dupliquée.", "success");
        // Rafraîchissement complet (grille, bulles, effectifs, alertes), en gardant la position de défilement.
        var scrollY = window.scrollY;
        renderPlanningTab(panel);
        window.scrollTo(0, scrollY);
      }
    }

    // Export Excel du planning : une ligne par livreur, une colonne par jour, sur la période choisie
    // (semaine affichée par défaut, 92 jours maximum), pour les livreurs du filtre d'entrepôt.
    function openExportXlsxModal() {
      LM.openModal({
        title: "Exporter le planning en Excel",
        bodyHtml:
          '<div class="form-row"><div class="field"><label>Du</label><input type="date" id="xlsStart" value="' + dates[0] + '" /></div>' +
          '<div class="field"><label>Au</label><input type="date" id="xlsEnd" value="' + weekEnd + '" /></div></div>' +
          '<p class="text-sm text-faint">Une ligne par livreur' + (planningFilters.entrepot ? " de l'entrepôt filtré" : "") + ', une colonne par jour (92 jours maximum).</p>',
        footerHtml: '<button class="btn btn-secondary" id="xlsCancel">Annuler</button><button class="btn btn-primary" id="xlsGo">Exporter</button>',
        onMount: function (m) {
          m.querySelector("#xlsCancel").addEventListener("click", LM.closeModal);
          m.querySelector("#xlsGo").addEventListener("click", function () {
            var st = m.querySelector("#xlsStart").value, en = m.querySelector("#xlsEnd").value;
            if (!st || !en || st > en) { LM.toast("Plage de dates invalide.", "danger"); return; }
            if (DB.daysBetweenIso(st, en) > 91) { LM.toast("La période ne peut pas dépasser 92 jours.", "danger"); return; }
            var days = []; for (var d = st; d <= en; d = addDaysIso(d, 1)) days.push(d);
            var head = ["Livreur", "Entrepôt(s)"].concat(days.map(function (d) { var dow = (new Date(d + "T12:00:00").getDay() + 6) % 7; return JOURS_SEMAINE[dow].slice(0, 3) + " " + fmtDayShort(d); })).concat(["Jours travaillés", "Heures prévues"]);
            var rows = [head];
            DB.list("livreurs").filter(function (l) {
              if (l.statut === "inactif") return false;
              if (planningFilters.entrepot && !DB.livreurAEntrepot(l, planningFilters.entrepot)) return false;
              return !l.dateEmbauche || l.dateEmbauche <= en;
            }).sort(function (a, b) { return DB.livreurNomComplet(a).localeCompare(DB.livreurNomComplet(b), "fr"); }).forEach(function (l) {
              var nj = 0, heures = 0;
              var cells = days.map(function (d) {
                if (!DB.livreurEmbaucheLe(l, d)) return "";
                var e = DB.planningEntreeFor(l.id, d);
                if (!e) return "";
                if (e.type === "travail") { nj++; heures += dureeHeures(e) || 0; return (e.heureDebut || "") + "–" + (e.heureFin || ""); }
                return dayTypeDef(e.type).label;
              });
              rows.push([DB.livreurNomComplet(l), (l.entrepotIds || []).map(function (id) { return DB.entrepotNom(id); }).filter(Boolean).join(", ")].concat(cells).concat([nj, Math.round(heures * 10) / 10]));
            });
            if (rows.length < 2) { LM.toast("Aucun livreur à exporter.", "danger"); return; }
            XLSXLite.downloadWorkbook("planning_" + st + "_" + en + ".xlsx", [{ name: "Planning", rows: rows, widths: [26, 24].concat(days.map(function () { return 13; })).concat([16, 14]) }]);
            LM.closeModal();
            LM.toast("Export Excel téléchargé.", "success");
          });
        }
      });
    }

    // Copie le planning de la semaine précédente vers la semaine affichée, pour les livreurs
    // affichés : les cases déjà remplies sont conservées, les absences issues d'une demande ne
    // sont pas recopiées (elles sont propres à des dates précises).
    function openCopyWeekModal() {
      var prevDates = weekDates(addDaysIso(currentWeekStart, -7));
      var toCreate = [], skipped = 0;
      livreurs.forEach(function (l) {
        dates.forEach(function (d, i) {
          if (!DB.livreurEmbaucheLe(l, d)) return;
          var src = DB.planningEntreeFor(l.id, prevDates[i]);
          if (!src || src.fromDemande) return;
          if (DB.planningEntreeFor(l.id, d)) { skipped++; return; }
          toCreate.push({ livreurId: l.id, date: d, patch: { type: src.type, heureDebut: src.heureDebut || "", heureFin: src.heureFin || "", pauseDuree: src.pauseDuree || 0, commentaire: "", fromDemande: false } });
        });
      });
      if (!toCreate.length) {
        LM.toast(skipped ? "Rien à copier : les cases correspondantes de cette semaine sont déjà remplies." : "La semaine précédente ne contient aucun planning à copier.", "info");
        return;
      }
      LM.confirmDialog("Copier <strong>" + toCreate.length + " case(s)</strong> de la semaine du " + DB.fmtDate(prevDates[0]) + " vers la semaine du " + DB.fmtDate(dates[0]) + " ?" +
        (skipped ? " " + skipped + " case(s) déjà remplie(s) seront conservées." : "") +
        (planningFilters.entrepot ? " (livreurs de l'entrepôt filtré uniquement)" : ""), function () {
        var res = DB.bulkUpsertPlanningEntree(toCreate);
        DB.logHistorique("Planning", "ajout", "Copie du planning de la semaine du " + DB.fmtDate(prevDates[0]) + " vers la semaine du " + DB.fmtDate(dates[0]) + " (" + res.count + " cases)");
        LM.toast(res.count + " case(s) copiée(s).", "success");
        renderPlanningTab(panel);
      });
    }

    function planningCellHtml(l, dateIso) {
      // Avant la date d'embauche du livreur : case grisée, non cliquable (pas de data-cell).
      if (!DB.livreurEmbaucheLe(l, dateIso)) {
        return '<td class="planning-cell planning-cell-prehire" title="' + LM.escapeHtml("Pas encore embauché(e) — embauche le " + DB.fmtDate(l.dateEmbauche)) + '"><div class="planning-cell-inner">—</div></td>';
      }
      var entry = DB.planningEntreeFor(l.id, dateIso);
      var type = entry ? entry.type : null;
      var def = type ? dayTypeDef(type) : null;
      var isDemande = !!(entry && entry.fromDemande);
      var cls, styleAttr = "", inner;
      if (!entry) {
        cls = "planning-cell-empty";
        inner = "+";
      } else if (type === "travail" || type === "repos") {
        // Types fixes : classe CSS dédiée (comme avant), pas de couleur personnalisable.
        cls = FIXED_TYPES[type].cls + (isDemande ? " pln-demande-marker" : "");
        inner = type === "travail" ?
          (def.short + '<span class="planning-cell-hours">' + LM.escapeHtml(entry.heureDebut || "") + '–' + LM.escapeHtml(entry.heureFin || "") + '</span>') :
          def.short;
      } else {
        // Type d'absence personnalisable (couleur définie dans Annexes) : le libellé réel choisi
        // s'affiche toujours (CP, RTT, Maladie...), qu'il vienne d'une saisie manuelle ou d'une
        // demande d'absence — une case issue d'une demande se distingue par une bordure
        // pointillée reprenant la même couleur (pln-demande-marker), plutôt qu'un texte générique.
        cls = isDemande ? "pln-demande-marker" : "";
        styleAttr = ' style="background:' + colorTint(def.color, 0.16) + ';color:' + LM.escapeHtml(def.color) + ';"';
        inner = def.label;
      }
      var titleParts = [];
      var warnMsg = warnCells[l.id + "|" + dateIso];
      if (warnMsg) { cls += " pln-warn"; titleParts.push("⚠ " + warnMsg); }
      if (entry && entry.commentaire) titleParts.push(entry.commentaire);
      if (isDemande) titleParts.push("Issu d'une demande d'absence");
      var title = titleParts.length ? ' title="' + LM.escapeHtml(titleParts.join(" — ")) + '"' : "";
      return '<td class="planning-cell ' + cls + '" data-cell="' + l.id + '|' + dateIso + '"' + (entry ? ' data-has-entry="1"' : '') + title + '><div class="planning-cell-inner"' + styleAttr + '>' + inner + '</div></td>';
    }

    // ------------------------------------------------------------------
    // Récapitulatif d'effectif par jour (ligne sous l'en-tête) : nombre de livreurs présents
    // (travail) mis en avant, puis répartition colorée repos / types d'absence (couleur définie
    // dans Annexes, même pour une case issue d'une demande — voir planningCellHtml), pour voir
    // d'un coup d'œil qui est présent sans avoir à compter les cases.
    function daySummaryHtml(dateIso) {
      var travail = 0, repos = 0;
      var others = {};
      livreurs.forEach(function (l) {
        if (!DB.livreurEmbaucheLe(l, dateIso)) return;
        var e = DB.planningEntreeFor(l.id, dateIso);
        if (!e) return;
        if (e.type === "travail") travail++;
        else if (e.type === "repos") repos++;
        else others[e.type] = (others[e.type] || 0) + 1;
      });

      var pillsHtml = "";
      if (repos > 0) pillsHtml += psumPill("repos", repos, FIXED_TYPES.repos.label, null);
      // Ordre d'affichage : celui de la liste de référence (Annexes), puis d'éventuels types
      // supprimés depuis (données existantes conservées, en gris).
      var seen = {};
      absenceTypes().forEach(function (it) {
        if (others[it.key]) { pillsHtml += psumPill(it.key, others[it.key], it.label, it.color); seen[it.key] = true; }
      });
      Object.keys(others).forEach(function (k) {
        if (!seen[k]) pillsHtml += psumPill(k, others[k], dayTypeDef(k).label, FALLBACK_COLOR);
      });

      var tooltipParts = [];
      tooltipParts.push(travail + " " + FIXED_TYPES.travail.label);
      if (repos) tooltipParts.push(repos + " " + FIXED_TYPES.repos.label);
      absenceTypes().forEach(function (it) { if (others[it.key]) tooltipParts.push(others[it.key] + " " + it.label); });
      Object.keys(others).forEach(function (k) { if (!seen[k]) tooltipParts.push(others[k] + " " + dayTypeDef(k).label); });

      var shortList = shortByDay[dateIso];
      if (shortList) tooltipParts.push("⚠ Sous-effectif : " + shortList.map(function (x) { return x.nom + " " + x.present + "/" + x.min; }).join(", "));
      return '<th class="planning-summary-cell' + (dateIso === todayIso ? " pln-today" : "") + (shortList ? " psum-short" : "") + '" title="' + LM.escapeHtml(tooltipParts.join(" · ")) + '">' +
        '<div class="psum-present' + (travail > 0 ? " psum-present-active" : "") + '">' + travail + '<span class="psum-present-label">présent' + (travail > 1 ? "s" : "") + '</span></div>' +
        (pillsHtml ? '<div class="psum-pills">' + pillsHtml + '</div>' : "") +
      '</th>';
    }
    // Bulles de la colonne « Livreur » : mêmes pastilles colorées que la ligne « Effectif du jour »,
    // mais comptées pour CE livreur sur la semaine affichée (jours de travail, repos, CP, RTT…).
    function livreurPillsHtml(l) {
      var travail = 0, repos = 0, others = {};
      dates.forEach(function (d) {
        if (!DB.livreurEmbaucheLe(l, d)) return;
        var e = DB.planningEntreeFor(l.id, d);
        if (!e) return;
        if (e.type === "travail") travail++;
        else if (e.type === "repos") repos++;
        else others[e.type] = (others[e.type] || 0) + 1;
      });
      var html = "";
      if (travail > 0) html += psumPill("travail", travail, FIXED_TYPES.travail.label, null);
      if (repos > 0) html += psumPill("repos", repos, FIXED_TYPES.repos.label, null);
      var seen = {};
      absenceTypes().forEach(function (it) {
        if (others[it.key]) { html += psumPill(it.key, others[it.key], it.label, it.color); seen[it.key] = true; }
      });
      Object.keys(others).forEach(function (k) {
        if (!seen[k]) html += psumPill(k, others[k], dayTypeDef(k).label, FALLBACK_COLOR);
      });
      return html ? '<div class="psum-pills pln-liv-pills">' + html + '</div>' : "";
    }

    function psumPill(key, count, label, color) {
      // "repos" garde sa classe CSS fixe ; tout type d'absence est coloré en style inline à
      // partir de sa couleur (personnalisable depuis Annexes).
      var cls = key === "repos" ? "psum-pill psum-repos" : (key === "travail" ? "psum-pill psum-travail" : "psum-pill");
      var styleAttr = color ? ' style="background:' + colorTint(color, 0.16) + ';color:' + LM.escapeHtml(color) + ';"' : "";
      return '<span class="' + cls + '"' + styleAttr + ' title="' + LM.escapeHtml(count + " " + label) + '">' + count + '</span>';
    }

    function openDayForm(livreur, dateIso) {
      var existing = DB.planningEntreeFor(livreur.id, dateIso);
      var reglages = DB.getPlanningReglages();
      var type = existing ? existing.type : "travail";
      var heureDebut = existing ? (existing.heureDebut || reglages.heureDebut) : reglages.heureDebut;
      var heureFin = existing ? (existing.heureFin || reglages.heureFin) : reglages.heureFin;
      var pauseDuree = existing && existing.pauseDuree !== undefined ? existing.pauseDuree : (reglages.pauseActive ? reglages.pauseDuree : 0);
      var commentaire = existing ? (existing.commentaire || "") : "";
      // Jours sur lesquels appliquer la saisie : la case cliquée par défaut, avec la possibilité
      // d'en ajouter d'autres (jour par jour ou par période) pour dupliquer la même journée-type
      // sur plusieurs jours en une seule fois.
      var jours = [dateIso];

      LM.openModal({
        title: LM.escapeHtml(DB.livreurNomComplet(livreur)) + " — " + DB.fmtDate(dateIso),
        wide: true,
        bodyHtml:
          '<form id="dayForm">' +
            '<div class="field"><label>Type de journée</label><select name="type" id="dayType">' +
              allTypeKeys().map(function (k) { return '<option value="' + k + '"' + (k === type ? " selected" : "") + '>' + LM.escapeHtml(dayTypeDef(k).label) + '</option>'; }).join("") +
            '</select></div>' +
            '<div id="travailFields" class="form-row"' + (type !== "travail" ? ' style="display:none;"' : '') + '>' +
              '<div class="field"><label>Heure de début</label><input type="time" name="heureDebut" value="' + LM.escapeHtml(heureDebut) + '" /></div>' +
              '<div class="field"><label>Heure de fin</label><input type="time" name="heureFin" value="' + LM.escapeHtml(heureFin) + '" /></div>' +
              '<div class="field"><label>Pause (min)</label><input type="number" name="pauseDuree" min="0" step="5" value="' + pauseDuree + '" /></div>' +
            '</div>' +
            '<div class="field"><label>Commentaire</label><input type="text" name="commentaire" value="' + LM.escapeHtml(commentaire) + '" placeholder="Optionnel" /></div>' +
            '<div class="field">' +
              '<label>Dupliquer sur d\'autres jours</label>' +
              '<p class="text-sm text-faint" style="margin-top:0;">La journée-type ci-dessus sera appliquée à tous les jours sélectionnés ci-dessous.</p>' +
              '<div class="date-picker-panel">' +
                '<div class="form-row" style="align-items:flex-end;margin-bottom:10px;">' +
                  '<div class="field mb-0"><label>Ajouter un jour</label><input type="date" id="dayDateSingle" /></div>' +
                  '<div class="field mb-0"><button type="button" class="btn btn-secondary btn-sm" id="btnAddDayDate">' + LM.icon("plus") + ' Ajouter</button></div>' +
                '</div>' +
                '<div class="form-row" style="align-items:flex-end;margin-bottom:10px;">' +
                  '<div class="field mb-0"><label>Du</label><input type="date" id="dayRangeStart" /></div>' +
                  '<div class="field mb-0"><label>Au</label><input type="date" id="dayRangeEnd" /></div>' +
                  '<div class="field mb-0"><button type="button" class="btn btn-secondary btn-sm" id="btnAddDayRange">' + LM.icon("plus") + ' Ajouter la période</button></div>' +
                '</div>' +
                '<div class="date-chip-list" id="dayChips"></div>' +
              '</div>' +
            '</div>' +
          '</form>',
        footerHtml:
          '<button class="btn btn-secondary" id="cancelBtn">Annuler</button>' +
          (existing ? '<button class="btn btn-danger" id="clearBtn">Effacer ce jour</button>' : '') +
          '<button class="btn btn-primary" id="saveBtn">Enregistrer</button>',
        onMount: function (modal) {
          renderDayChips();

          modal.querySelector("#dayType").addEventListener("change", function (e) {
            modal.querySelector("#travailFields").style.display = e.target.value === "travail" ? "flex" : "none";
          });
          modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);

          modal.querySelector("#btnAddDayDate").addEventListener("click", function () {
            var input = modal.querySelector("#dayDateSingle");
            var v = input.value;
            if (!v) return;
            if (jours.indexOf(v) === -1) { jours.push(v); jours.sort(); renderDayChips(); }
            input.value = "";
          });
          modal.querySelector("#btnAddDayRange").addEventListener("click", function () {
            var start = modal.querySelector("#dayRangeStart").value;
            var end = modal.querySelector("#dayRangeEnd").value;
            if (!start || !end || start > end) { LM.toast("Période invalide.", "danger"); return; }
            var cur = start, added = 0;
            while (cur <= end) {
              if (jours.indexOf(cur) === -1) { jours.push(cur); added++; }
              cur = addDaysIso(cur, 1);
            }
            jours.sort();
            renderDayChips();
            if (added) LM.toast(added + " jour(s) ajouté(s).", "success");
          });

          if (existing) {
            modal.querySelector("#clearBtn").addEventListener("click", function () {
              DB.removePlanningEntree(livreur.id, dateIso);
              LM.toast("Case effacée.", "success");
              LM.closeModal();
              renderBody();
              renderSummaryRow();
            });
          }
          modal.querySelector("#saveBtn").addEventListener("click", function () {
            if (!jours.length) { LM.toast("Sélectionnez au moins un jour.", "danger"); return; }
            var fd = new FormData(modal.querySelector("#dayForm"));
            var t = fd.get("type");
            // Une saisie manuelle prévaut toujours sur une éventuelle demande d'absence associée
            // au(x) jour(s) : on efface l'indicateur "fromDemande" pour repasser la case en
            // saisie normale (bordure pointillée retirée, la case suit alors uniquement le type
            // choisi ci-dessus).
            var patch = { type: t, commentaire: (fd.get("commentaire") || "").toString().trim(), fromDemande: false };
            if (t === "travail") {
              patch.heureDebut = fd.get("heureDebut") || reglages.heureDebut;
              patch.heureFin = fd.get("heureFin") || reglages.heureFin;
              patch.pauseDuree = Number(fd.get("pauseDuree")) || 0;
            } else {
              patch.heureDebut = ""; patch.heureFin = ""; patch.pauseDuree = 0;
            }
            // Jours antérieurs à l'embauche (dupliqués par date ou par période) : ignorés.
            var joursValides = jours.filter(function (j) { return DB.livreurEmbaucheLe(livreur, j); });
            var avantEmbauche = jours.length - joursValides.length;
            if (!joursValides.length) { LM.toast("Tous les jours sélectionnés sont antérieurs à la date d'embauche (" + DB.fmtDate(livreur.dateEmbauche) + ").", "danger"); return; }
            var toUpsert = joursValides.map(function (j) { return { livreurId: livreur.id, date: j, patch: patch }; });
            var result = DB.bulkUpsertPlanningEntree(toUpsert);
            if (!result.saved) {
              LM.toast("Enregistrement impossible (espace de stockage local insuffisant).", "danger");
              return;
            }
            LM.toast((joursValides.length > 1 ? joursValides.length + " jours enregistrés." : "Journée enregistrée.") +
              (avantEmbauche ? " " + avantEmbauche + " jour(s) antérieur(s) à l'embauche ignoré(s)." : ""), "success");
            LM.closeModal();
            // On rafraîchit systématiquement la grille ET la ligne "Effectif du jour" : même un
            // simple changement d'horaires (sans changer le type) peut faire évoluer d'autres
            // éléments dérivés (heures supplémentaires...), et le nombre de présents doit de
            // toute façon toujours refléter l'état réel de la grille juste en dessous.
            renderBody();
            renderSummaryRow();
          });

          function renderDayChips() {
            var wrap = modal.querySelector("#dayChips");
            wrap.innerHTML = jours.length ? jours.map(function (j) {
              return '<span class="date-chip">' + DB.fmtDate(j) + (j === dateIso ? '' : '<button type="button" data-rmjour="' + j + '">' + LM.icon("close") + '</button>') + '</span>';
            }).join("") : '<span class="text-faint text-sm">Aucun jour sélectionné.</span>';
            wrap.querySelectorAll("[data-rmjour]").forEach(function (btn) {
              btn.addEventListener("click", function () {
                var v = btn.getAttribute("data-rmjour");
                jours = jours.filter(function (j) { return j !== v; });
                renderDayChips();
              });
            });
          }
        }
      });
    }

    // ------------------------------------------------------------------
    // Génération automatique : pour chaque livreur sélectionné et chaque jour de la période,
    // applique la demande d'absence en cours si elle existe, sinon "Repos" le dimanche (si non
    // travaillé) ou "Travail" aux horaires par défaut.
    // ------------------------------------------------------------------
    function openProposerPlanningModal() {
      var reglages = DB.getPlanningReglages();

      if (!livreurs.length) { LM.toast("Aucun livreur disponible pour générer un planning.", "danger"); return; }

      LM.openModal({
        title: "Proposer un planning automatique",
        wide: true,
        bodyHtml:
          '<p class="text-sm text-faint" style="margin-top:0;">Le planning est généré à partir des demandes d\'absence enregistrées (onglet Historique des demandes) et des paramètres par défaut (onglet Paramètres planning). Les jours sans demande sont marqués « Travail », ou « Repos » le dimanche si le travail dominical est désactivé.</p>' +
          '<div class="form-row">' +
            '<div class="field"><label>Du</label><input type="date" id="propDateStart" value="' + dates[0] + '" /></div>' +
            '<div class="field"><label>Au</label><input type="date" id="propDateEnd" value="' + dates[6] + '" /></div>' +
          '</div>' +
          '<div class="field"><label>Livreurs concernés</label>' +
            '<div class="planning-livreur-chip-list">' +
              livreurs.map(function (l) {
                return '<label class="planning-livreur-check"><input type="checkbox" data-proplivreur="' + l.id + '" checked /> ' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</label>';
              }).join("") +
            '</div>' +
          '</div>' +
          '<div class="checkbox-row" style="margin-top:6px;">' +
            '<input type="checkbox" id="propEcraser" />' +
            '<label for="propEcraser" style="margin:0;">Remplacer les jours déjà planifiés (sinon, seules les cases vides sont complétées)</label>' +
          '</div>',
        footerHtml:
          '<button class="btn btn-secondary" id="cancelBtn">Annuler</button>' +
          '<button class="btn btn-wand" id="genBtn">' + LM.icon("wand") + ' Générer le planning</button>',
        onMount: function (modal) {
          modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
          modal.querySelector("#genBtn").addEventListener("click", function () {
            var start = modal.querySelector("#propDateStart").value;
            var end = modal.querySelector("#propDateEnd").value;
            if (!start || !end || start > end) { LM.toast("Période invalide.", "danger"); return; }
            var selectedIds = Array.prototype.slice.call(modal.querySelectorAll("[data-proplivreur]"))
              .filter(function (cb) { return cb.checked; })
              .map(function (cb) { return cb.getAttribute("data-proplivreur"); });
            if (!selectedIds.length) { LM.toast("Sélectionnez au moins un livreur.", "danger"); return; }
            var ecraser = modal.querySelector("#propEcraser").checked;

            var jours = [];
            var d = start;
            while (d <= end) { jours.push(d); d = addDaysIso(d, 1); }

            // Au-delà de deux mois, on demande confirmation avant de générer : la période est
            // probablement plus large que voulu (le champ "Au" est resté sur une vieille valeur, etc.).
            if (jours.length > 62) {
              LM.confirmDialog(
                "La période sélectionnée couvre " + jours.length + " jours pour " + selectedIds.length + " livreur(s), soit " +
                (jours.length * selectedIds.length) + " case(s) à générer. Continuer ?",
                doGenerate
              );
            } else {
              doGenerate();
            }

            function doGenerate() {
              // On construit la liste des cases à écrire, puis on les enregistre en une seule
              // fois (DB.bulkUpsertPlanningEntree) plutôt qu'une sauvegarde par case : avec des
              // sauvegardes individuelles, générer plusieurs centaines de cases ré-écrit
              // l'intégralité des données de l'application à chaque case et fige le navigateur.
              //
              // On pré-indexe aussi les cases déjà planifiées et les demandes d'absence (une
              // seule fois, en O(n)) au lieu d'appeler DB.planningEntreeFor / DB.demandeAbsencePour
              // (recherche linéaire) pour chaque case à générer : avec des tableaux qui grossissent
              // mois après mois, ces recherches répétées suffisaient à elles seules à geler le
              // navigateur sur une génération portant sur plusieurs mois et plusieurs livreurs,
              // même une fois la sauvegarde elle-même regroupée en un seul appel.
              var existingIndex = {};
              DB.list("planningEntrees").forEach(function (e) { existingIndex[e.livreurId + "|" + e.date] = e; });

              var demandesIndex = {};
              DB.list("demandesAbsence").forEach(function (dem) {
                if (!Array.isArray(dem.jours)) return;
                dem.jours.forEach(function (j) {
                  var key = dem.livreurId + "|" + j;
                  var cur = demandesIndex[key];
                  if (!cur || (dem.dateDemande || "") > (cur.dateDemande || "")) demandesIndex[key] = dem;
                });
              });

              var toUpsert = [];
              var skipped = 0;
              var avantEmbauche = 0;
              selectedIds.forEach(function (livId) {
                var livGen = DB.get("livreurs", livId);
                jours.forEach(function (dateIso) {
                  // Pas de génération avant la date d'embauche du livreur.
                  if (!DB.livreurEmbaucheLe(livGen, dateIso)) { avantEmbauche++; return; }
                  var key = livId + "|" + dateIso;
                  var existing = existingIndex[key];
                  if (existing && !ecraser) { skipped++; return; }
                  var demande = demandesIndex[key];
                  var patch;
                  if (demande) {
                    // Case issue d'une demande d'absence : marquée fromDemande pour un affichage
                    // dédié dans la grille ("Repos - demande"), quel que soit le type réel de la
                    // demande (le motif reste conservé en commentaire).
                    patch = { type: demande.type, heureDebut: "", heureFin: "", pauseDuree: 0, commentaire: demande.motif || "", fromDemande: true };
                  } else {
                    var jsDay = new Date(dateIso + "T00:00:00").getDay();
                    if (jsDay === 0 && !reglages.dimancheTravaille) {
                      patch = { type: "repos", heureDebut: "", heureFin: "", pauseDuree: 0, commentaire: "", fromDemande: false };
                    } else {
                      patch = {
                        type: "travail",
                        heureDebut: reglages.heureDebut, heureFin: reglages.heureFin,
                        pauseDuree: reglages.pauseActive ? reglages.pauseDuree : 0,
                        commentaire: "",
                        fromDemande: false
                      };
                    }
                  }
                  toUpsert.push({ livreurId: livId, date: dateIso, patch: patch });
                });
              });

              var result = DB.bulkUpsertPlanningEntree(toUpsert);

              if (!result.saved) {
                // La génération a bien été calculée mais n'a pas pu être enregistrée (le plus
                // souvent : quota de stockage local dépassé). On prévient clairement plutôt que
                // de laisser croire que tout s'est bien passé.
                LM.toast("La génération a échoué à l'enregistrement (espace de stockage local insuffisant). Réduisez la période ou le nombre de livreurs, ou libérez de l'espace, puis réessayez.", "danger");
                return;
              }

              var msg = toUpsert.length + " jour(s) généré(s) pour " + selectedIds.length + " livreur(s)" +
                (skipped ? " (" + skipped + " case(s) déjà planifiée(s) conservée(s))" : "") + "." +
                (avantEmbauche ? " " + avantEmbauche + " case(s) antérieure(s) à l'embauche ignorée(s)." : "");
              LM.toast(msg, "success");
              LM.closeModal();
              renderPlanningTab(panel);
            }
          });
        }
      });
    }

    // ------------------------------------------------------------------
    // Export PDF du planning : période + livreurs au choix (par défaut tous), un rapport
    // imprimable avec une section par livreur — utile notamment lorsqu'un livreur demande une
    // copie de son propre planning (chaque section démarre sur une nouvelle page à l'impression).
    // ------------------------------------------------------------------
    function openExportPlanningPdfModal() {
      if (!livreurs.length) { LM.toast("Aucun livreur disponible pour l'export.", "danger"); return; }

      LM.openModal({
        title: "Exporter le planning en PDF",
        wide: true,
        bodyHtml:
          '<p class="text-sm text-faint" style="margin-top:0;">Générez un planning imprimable pour un ou plusieurs livreurs, sur la période de votre choix — pratique par exemple lorsqu\'un livreur demande une copie de son planning.</p>' +
          '<div class="form-row">' +
            '<div class="field"><label>Du</label><input type="date" id="pplDateStart" value="' + dates[0] + '" /></div>' +
            '<div class="field"><label>Au</label><input type="date" id="pplDateEnd" value="' + dates[6] + '" /></div>' +
          '</div>' +
          '<div class="field">' +
            '<label>Livreurs concernés</label>' +
            '<div class="flex gap-10" style="margin-bottom:8px;">' +
              '<button type="button" class="btn btn-ghost btn-sm" id="pplAll">Tout cocher</button>' +
              '<button type="button" class="btn btn-ghost btn-sm" id="pplNone">Tout décocher</button>' +
            '</div>' +
            '<div class="planning-livreur-chip-list">' +
              livreurs.map(function (l) {
                return '<label class="planning-livreur-check"><input type="checkbox" data-ppllivreur="' + l.id + '" checked /> ' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</label>';
              }).join("") +
            '</div>' +
          '</div>' +
          '<div class="field"><label>Sections à inclure</label>' +
          [
            { key: "apercu", label: "Vue d\'ensemble (grille livreurs × jours)" },
            { key: "synthese", label: "Synthèse par livreur (jours, absences, heures)" },
            { key: "attention", label: "Points d\'attention (sous-effectif, jours consécutifs, repos, congés dépassés)" },
            { key: "demandes", label: "Demandes d\'absence de la période" },
            { key: "soldes", label: "Soldes de congés (CP / RTT)" },
            { key: "detail", label: "Détail jour par jour (une page par livreur)" }
          ].map(function (x) { return '<label class="checkbox-row" style="margin-bottom:8px;"><input type="checkbox" data-pplsection="' + x.key + '" checked /> ' + x.label + '</label>'; }).join("") +
          '</div>',
        footerHtml:
          '<button class="btn btn-secondary" id="cancelBtn">Annuler</button>' +
          '<button class="btn btn-pdf" id="pplGo">' + LM.icon("file") + ' Générer le PDF</button>',
        onMount: function (modal) {
          modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
          modal.querySelector("#pplAll").addEventListener("click", function () {
            modal.querySelectorAll("[data-ppllivreur]").forEach(function (cb) { cb.checked = true; });
          });
          modal.querySelector("#pplNone").addEventListener("click", function () {
            modal.querySelectorAll("[data-ppllivreur]").forEach(function (cb) { cb.checked = false; });
          });
          modal.querySelector("#pplGo").addEventListener("click", function () {
            var start = modal.querySelector("#pplDateStart").value;
            var end = modal.querySelector("#pplDateEnd").value;
            if (!start || !end || start > end) { LM.toast("Période invalide.", "danger"); return; }
            var selectedIds = Array.prototype.slice.call(modal.querySelectorAll("[data-ppllivreur]"))
              .filter(function (cb) { return cb.checked; })
              .map(function (cb) { return cb.getAttribute("data-ppllivreur"); });
            if (!selectedIds.length) { LM.toast("Sélectionnez au moins un livreur.", "danger"); return; }
            var selectedLivreurs = selectedIds.map(function (id) { return DB.get("livreurs", id); }).filter(Boolean)
              .sort(function (a, b) { return DB.livreurNomComplet(a).localeCompare(DB.livreurNomComplet(b)); });
            var secs = {};
            Array.prototype.slice.call(modal.querySelectorAll("[data-pplsection]")).forEach(function (cb) { secs[cb.getAttribute("data-pplsection")] = cb.checked; });
            if (!Object.keys(secs).some(function (k) { return secs[k]; })) { LM.toast("Sélectionnez au moins une section à inclure.", "danger"); return; }
            LM.closeModal();
            exportPlanningPdf(selectedLivreurs, start, end, secs);
          });
        }
      });
    }

    function exportPlanningPdf(selectedLivreurs, start, end, sec) {
      sec = sec || { apercu: true, synthese: true, attention: true, demandes: true, soldes: true, detail: true };
      var jours = [];
      var d = start;
      while (d <= end && jours.length < 800) { jours.push(d); d = addDaysIso(d, 1); }

      var periodeLabel = "Période : " + DB.fmtDate(start) + " → " + DB.fmtDate(end) + " (" + jours.length + " jour(s))";
      var subtitle = LM.escapeHtml(periodeLabel + "\n" + selectedLivreurs.length + " livreur(s) sélectionné(s)");
      var selIds = {};
      selectedLivreurs.forEach(function (l) { selIds[l.id] = true; });
      var typeKeys = allTypeKeys();

      function hoursOf(e) {
        if (!e || e.type !== "travail") return 0;
        var a = hhmmToH(e.heureDebut), b = hhmmToH(e.heureFin);
        if (a === null || b === null) return 0;
        var h = b - a; if (h < 0) h += 24;
        h -= (Number(e.pauseDuree) || 0) / 60;
        return h > 0 ? h : 0;
      }
      function hhmmToH(t) { var m = /^(\d{1,2}):(\d{2})$/.exec(t || ""); return m ? Number(m[1]) + Number(m[2]) / 60 : null; }
      function fmtH(h) { return (Math.round(h * 10) / 10).toLocaleString("fr-FR") + " h"; }

      // Statistiques par livreur sur la période.
      var stats = {};
      var totalCells = 0, filledCells = 0, travailCells = 0, totalHeures = 0;
      selectedLivreurs.forEach(function (l) {
        var st = stats[l.id] = { travail: 0, repos: 0, abs: {}, nonPlanif: 0, heures: 0, horsEmbauche: 0 };
        jours.forEach(function (dt) {
          if (!DB.livreurEmbaucheLe(l, dt)) { st.horsEmbauche++; return; }
          totalCells++;
          var e = DB.planningEntreeFor(l.id, dt);
          if (!e) { st.nonPlanif++; return; }
          filledCells++;
          if (e.type === "travail") { st.travail++; travailCells++; var h = hoursOf(e); st.heures += h; totalHeures += h; }
          else if (e.type === "repos") st.repos++;
          else st.abs[e.type] = (st.abs[e.type] || 0) + 1;
        });
      });
      var couverture = totalCells ? Math.round((filledCells / totalCells) * 100) : 0;
      var nbAbsTot = 0;
      selectedLivreurs.forEach(function (l) { Object.keys(stats[l.id].abs).forEach(function (k) { nbAbsTot += stats[l.id].abs[k]; }); });

      var kpisHtml =
        '<div class="pr-kpis">' +
          '<div class="pr-kpi"><div class="pr-kpi-label">Livreurs</div><div class="pr-kpi-value">' + selectedLivreurs.length + '</div></div>' +
          '<div class="pr-kpi"><div class="pr-kpi-label">Jours couverts</div><div class="pr-kpi-value">' + jours.length + '</div></div>' +
          '<div class="pr-kpi"><div class="pr-kpi-label">Jours de travail (total)</div><div class="pr-kpi-value">' + travailCells + '</div></div>' +
          '<div class="pr-kpi"><div class="pr-kpi-label">Taux de remplissage</div><div class="pr-kpi-value">' + couverture + '%</div></div>' +
        '</div>' +
        '<div class="pr-kpis">' +
          '<div class="pr-kpi"><div class="pr-kpi-label">Heures planifiées (net de pause)</div><div class="pr-kpi-value">' + fmtH(totalHeures) + '</div></div>' +
          '<div class="pr-kpi"><div class="pr-kpi-label">Jours d\'absence / congé</div><div class="pr-kpi-value">' + nbAbsTot + '</div></div>' +
          '<div class="pr-kpi"><div class="pr-kpi-label">Cases non planifiées</div><div class="pr-kpi-value">' + (totalCells - filledCells) + '</div></div>' +
        '</div>';

      function pdfTypeBadge(type) {
        if (!type) return '<span class="pr-badge pr-badge-neutral">Non planifié</span>';
        var def = dayTypeDef(type);
        if (FIXED_TYPES[type]) {
          var cls = type === "travail" ? "pr-badge-success" : "pr-badge-neutral";
          return '<span class="pr-badge ' + cls + '">' + LM.escapeHtml(def.label) + '</span>';
        }
        return '<span class="pr-badge" style="background:' + colorTint(def.color, 0.16) + ';color:' + LM.escapeHtml(def.color) + ';">' + LM.escapeHtml(def.label) + '</span>';
      }
      function cellStyle(type) {
        if (type === "travail") return "background:#e3f4ec;color:#128a5f;";
        if (type === "repos") return "background:#eef0f4;color:#6b7280;";
        var def = dayTypeDef(type);
        return "background:" + colorTint(def.color, 0.18) + ";color:" + def.color + ";";
      }

      var body = kpisHtml;

      // --- Vue d'ensemble : grille livreur × jour, découpée par blocs de 14 jours -------------
      if (sec.apercu) {
        body += '<div class="pr-section-title">Vue d\'ensemble du planning</div>';
        var CH = 14;
        for (var c0 = 0; c0 < jours.length; c0 += CH) {
          var chunk = jours.slice(c0, c0 + CH);
          body += '<div class="pr-avoid"><table class="pr-table" style="table-layout:fixed;"><thead><tr><th style="width:110px;">Livreur</th>' +
            chunk.map(function (dt) {
              var jd = new Date(dt + "T12:00:00").getDay();
              return '<th style="text-align:center;padding:4px 1px;font-size:9px;">' + JOURS_SEMAINE[jd === 0 ? 6 : jd - 1].slice(0, 3) + '<br>' + dt.slice(8, 10) + '/' + dt.slice(5, 7) + '</th>';
            }).join("") + '</tr></thead><tbody>' +
            selectedLivreurs.map(function (l) {
              return '<tr><td><strong>' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</strong></td>' + chunk.map(function (dt) {
                if (!DB.livreurEmbaucheLe(l, dt)) return '<td style="text-align:center;color:#c4c9d4;font-size:9px;">·</td>';
                var e = DB.planningEntreeFor(l.id, dt);
                if (!e) return '<td style="text-align:center;color:#c4c9d4;font-size:9px;">–</td>';
                var def = dayTypeDef(e.type);
                var txt = e.type === "travail" ? ((e.heureDebut || "").replace(":", "h").replace(/h00$/, "h") + '<br>' + (e.heureFin || "").replace(":", "h").replace(/h00$/, "h")) : LM.escapeHtml((def.short || def.label).slice(0, 5));
                return '<td style="text-align:center;padding:3px 1px;font-size:8.5px;line-height:1.15;' + cellStyle(e.type) + '">' + txt + '</td>';
              }).join("") + '</tr>';
            }).join("") + '</tbody></table></div>';
        }
        body += '<div class="pr-legend">' + typeKeys.map(function (k) {
          var def = dayTypeDef(k);
          var col = k === "travail" ? "#128a5f" : (k === "repos" ? "#9aa1b1" : def.color);
          return '<span><i style="background:' + col + ';"></i>' + LM.escapeHtml(def.label) + '</span>';
        }).join("") + '<span><i style="background:#e5e7eb;"></i>– non planifié</span><span>· avant l\'embauche</span></div>';
      }

      // --- Synthèse par livreur ----------------------------------------------------------------
      if (sec.synthese) {
        var usedAbs = typeKeys.filter(function (k) {
          return k !== "travail" && k !== "repos" && selectedLivreurs.some(function (l) { return stats[l.id].abs[k]; });
        });
        body += '<div class="pr-section-title">Synthèse par livreur</div>' +
          '<table class="pr-table"><thead><tr><th>Livreur</th><th class="num">Travail</th><th class="num">Repos</th>' +
          usedAbs.map(function (k) { return '<th class="num">' + LM.escapeHtml(dayTypeDef(k).label) + '</th>'; }).join("") +
          '<th class="num">Non planifié</th><th class="num">Heures</th><th class="num">Moy. h / jour travaillé</th></tr></thead><tbody>' +
          selectedLivreurs.map(function (l) {
            var st = stats[l.id];
            return '<tr><td><strong>' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</strong></td><td class="num">' + st.travail + '</td><td class="num">' + st.repos + '</td>' +
              usedAbs.map(function (k) { return '<td class="num">' + (st.abs[k] || 0) + '</td>'; }).join("") +
              '<td class="num">' + st.nonPlanif + '</td><td class="num">' + fmtH(st.heures) + '</td><td class="num">' + (st.travail ? fmtH(st.heures / st.travail) : "—") + '</td></tr>';
          }).join("") + '</tbody></table>' +
          LM.prBars(selectedLivreurs.map(function (l) { return { label: DB.livreurNomComplet(l), value: stats[l.id].heures, text: fmtH(stats[l.id].heures), color: LM.PR_COL.primary }; }));
      }

      // --- Points d'attention ------------------------------------------------------------------
      if (sec.attention) {
        var al = DB.planningAlertes(start, end);
        var consec = al.consecutifs.filter(function (a) { return selIds[a.livreurId]; });
        var repos = al.reposInsuffisant.filter(function (a) { return selIds[a.livreurId]; });
        var sous = [];
        jours.forEach(function (dt) { DB.planningSousEffectif(dt).forEach(function (s) { sous.push({ date: dt, s: s }); }); });
        var year = Number(end.slice(0, 4));
        var depasses = DB.congesDepasses(year).filter(function (x) { return selIds[x.livreur.id]; });
        body += '<div class="pr-section-title">Points d\'attention</div>';
        if (!consec.length && !repos.length && !sous.length && !depasses.length) {
          body += '<p class="pr-empty">Aucun point d\'attention sur la période (effectifs, repos, jours consécutifs et droits à congés conformes).</p>';
        } else {
          if (sous.length) {
            body += '<div class="pr-sub">Entrepôts en sous-effectif (' + sous.length + ')</div><table class="pr-table"><thead><tr><th>Date</th><th>Entrepôt</th><th class="num">Présents</th><th class="num">Minimum</th></tr></thead><tbody>' +
              sous.map(function (x) { return '<tr><td>' + DB.fmtDate(x.date) + '</td><td>' + LM.escapeHtml(x.s.nom) + '</td><td class="num">' + x.s.present + '</td><td class="num">' + x.s.min + '</td></tr>'; }).join("") + '</tbody></table>';
          }
          if (consec.length) {
            body += '<div class="pr-sub">Jours travaillés consécutifs au-delà du maximum (' + consec.length + ')</div><table class="pr-table"><thead><tr><th>Livreur</th><th>Date</th><th class="num">Jours consécutifs</th><th>Série commencée le</th></tr></thead><tbody>' +
              consec.map(function (a) { return '<tr><td>' + LM.escapeHtml(DB.livreurNom(a.livreurId) || "Livreur supprimé") + '</td><td>' + DB.fmtDate(a.date) + '</td><td class="num">' + a.run + '</td><td>' + DB.fmtDate(a.debut) + '</td></tr>'; }).join("") + '</tbody></table>';
          }
          if (repos.length) {
            body += '<div class="pr-sub">Repos quotidien insuffisant (' + repos.length + ')</div><table class="pr-table"><thead><tr><th>Livreur</th><th>Date</th><th class="num">Repos entre 2 journées</th></tr></thead><tbody>' +
              repos.map(function (a) { return '<tr><td>' + LM.escapeHtml(DB.livreurNom(a.livreurId) || "Livreur supprimé") + '</td><td>' + DB.fmtDate(a.date) + '</td><td class="num">' + a.heures + ' h</td></tr>'; }).join("") + '</tbody></table>';
          }
          if (depasses.length) {
            body += '<div class="pr-sub">Droits à congés dépassés en ' + year + ' (' + depasses.length + ')</div><table class="pr-table"><thead><tr><th>Livreur</th><th>Type</th><th class="num">Droit</th><th class="num">Pris</th><th class="num">Excédent</th></tr></thead><tbody>' +
              depasses.map(function (x) { return '<tr><td>' + LM.escapeHtml(DB.livreurNomComplet(x.livreur)) + '</td><td>' + (x.type === "cp" ? "Congés payés" : "RTT") + '</td><td class="num">' + x.droit + '</td><td class="num">' + x.pris + '</td><td class="num">' + x.exces + '</td></tr>'; }).join("") + '</tbody></table>';
          }
        }
      }

      // --- Demandes d'absence de la période ----------------------------------------------------
      if (sec.demandes) {
        var dems = DB.list("demandesAbsence").filter(function (dm) {
          return selIds[dm.livreurId] && (dm.jours || []).some(function (j) { return j >= start && j <= end; });
        }).sort(function (a, b) { return (a.jours && b.jours ? ((a.jours[0] || "").localeCompare(b.jours[0] || "")) : 0); });
        body += '<div class="pr-section-title">Demandes d\'absence de la période (' + dems.length + ')</div>' +
          (dems.length ?
            '<table class="pr-table"><thead><tr><th>Livreur</th><th>Demande du</th><th>Type</th><th>Jours concernés (période)</th><th>Motif</th></tr></thead><tbody>' +
              dems.map(function (dm) {
                var l = DB.get("livreurs", dm.livreurId);
                var inP = (dm.jours || []).filter(function (j) { return j >= start && j <= end; });
                return '<tr><td>' + LM.escapeHtml(l ? DB.livreurNomComplet(l) : "Livreur supprimé") + '</td><td>' + DB.fmtDate(dm.dateDemande) + '</td><td>' + pdfTypeBadge(dm.type) + '</td><td>' + formatJoursCompact(inP).replace(/<[^>]*>/g, "") + ' <span class="pr-desc">(' + inP.length + ' j)</span></td><td>' + (dm.motif ? LM.escapeHtml(dm.motif) : "—") + '</td></tr>';
              }).join("") + '</tbody></table>' : '<p class="pr-empty">Aucune demande d\'absence sur cette période.</p>');
      }

      // --- Soldes de congés --------------------------------------------------------------------
      if (sec.soldes) {
        var yr = Number(end.slice(0, 4));
        var rowsS = selectedLivreurs.map(function (l) { return { l: l, sc: DB.soldeConges(l, yr) }; }).filter(function (x) { return x.sc.cp.suivi || x.sc.rtt.suivi; });
        body += '<div class="pr-section-title">Soldes de congés ' + yr + '</div>' +
          (rowsS.length ?
            '<table class="pr-table"><thead><tr><th>Livreur</th><th class="num">CP droit</th><th class="num">CP pris</th><th class="num">CP restant</th><th class="num">RTT droit</th><th class="num">RTT pris</th><th class="num">RTT restant</th></tr></thead><tbody>' +
              rowsS.map(function (x) {
                var cp = x.sc.cp, rt = x.sc.rtt;
                var rest = function (o) { return o.suivi ? '<td class="num"' + (o.depasse ? ' style="color:#b83636;font-weight:700;"' : '') + '>' + o.restant + '</td>' : '<td class="num">—</td>'; };
                return '<tr><td>' + LM.escapeHtml(DB.livreurNomComplet(x.l)) + '</td><td class="num">' + (cp.suivi ? cp.droit : "—") + '</td><td class="num">' + (cp.suivi ? cp.pris : "—") + '</td>' + rest(cp) +
                  '<td class="num">' + (rt.suivi ? rt.droit : "—") + '</td><td class="num">' + (rt.suivi ? rt.pris : "—") + '</td>' + rest(rt) + '</tr>';
              }).join("") + '</tbody></table>' : '<p class="pr-empty">Aucun droit à congés (CP / RTT) n\'est suivi pour ces livreurs.</p>');
      }

      // --- Détail jour par jour, un livreur par page -------------------------------------------
      if (sec.detail) {
        body += selectedLivreurs.map(function (l, idx) {
          var st = stats[l.id];
          var nbAbs = 0; Object.keys(st.abs).forEach(function (k) { nbAbs += st.abs[k]; });
          var rows = jours.map(function (dt) {
            var jsDay = new Date(dt + "T00:00:00").getDay();
            var jourNom = JOURS_SEMAINE[jsDay === 0 ? 6 : jsDay - 1];
            if (!DB.livreurEmbaucheLe(l, dt)) {
              return '<tr><td>' + jourNom + ' ' + DB.fmtDate(dt) + '</td>' +
                '<td><span class="pr-badge pr-badge-neutral">Pas encore embauché(e)</span></td><td>—</td><td class="num">—</td><td>Embauche le ' + DB.fmtDate(l.dateEmbauche) + '</td></tr>';
            }
            var e = DB.planningEntreeFor(l.id, dt);
            var horaires = e && e.type === "travail" ? (LM.escapeHtml(e.heureDebut || "") + '–' + LM.escapeHtml(e.heureFin || "") + (Number(e.pauseDuree) ? ' <span class="pr-desc">(pause ' + Number(e.pauseDuree) + ' min)</span>' : '')) : "—";
            return '<tr>' +
              '<td>' + jourNom + ' ' + DB.fmtDate(dt) + '</td>' +
              '<td>' + pdfTypeBadge(e ? e.type : null) + (e && e.fromDemande ? ' <span class="pr-badge pr-badge-neutral">Sur demande</span>' : '') + '</td>' +
              '<td>' + horaires + '</td>' +
              '<td class="num">' + (e && e.type === "travail" && hoursOf(e) ? fmtH(hoursOf(e)) : "—") + '</td>' +
              '<td>' + (e && e.commentaire ? LM.escapeHtml(e.commentaire) : "—") + '</td>' +
            '</tr>';
          }).join("");
          return '<div class="pr-pagebreak">' +
            '<div class="pr-section-title">' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</div>' +
            '<p style="font-size:11.5px;color:#6b7280;margin:0 0 10px;">' + st.travail + ' jour(s) de travail · ' + st.repos + ' jour(s) de repos · ' + nbAbs + ' jour(s) d\'absence/congé · ' + fmtH(st.heures) + ' planifiées' + (st.nonPlanif ? ' · ' + st.nonPlanif + ' non planifié(s)' : '') + '</p>' +
            '<table class="pr-table"><thead><tr><th>Jour</th><th>Type</th><th>Horaires</th><th class="num">Durée nette</th><th>Commentaire</th></tr></thead><tbody>' + rows + '</tbody></table>' +
          '</div>';
        }).join("");
      }

      LM.printReport("Planning des livreurs", body, { subtitle: subtitle });
    }
  }

  // ------------------------------------------------------------------
  // Onglet Historique des demandes
  // ------------------------------------------------------------------
  function renderHistoriqueTab(panel) {
    var livreurs = DB.list("livreurs");

    panel.innerHTML =
      '<div class="card-header" style="margin-top:6px;"><div><h3>Historique des demandes d\'absence</h3><p class="text-sm">Congés, RTT, arrêts maladie... déclarés par les livreurs. Ces demandes alimentent la génération automatique du planning.</p></div>' +
        '<button class="btn btn-primary" id="btnNewDemande">' + LM.icon("plus") + ' Nouvelle demande</button>' +
      '</div>' +
      '<div class="form-row" style="margin-bottom:10px;">' +
        '<div class="field mb-0"><label>Recherche</label><input type="search" id="hdq" placeholder="Livreur, motif…" value="' + LM.escapeHtml(histFilters.q) + '" /></div>' +
        '<div class="field mb-0"><label>Type</label><select id="hdType"><option value="">Tous types</option>' +
          motifTypeKeys().map(function (k) { return '<option value="' + k + '"' + (k === histFilters.type ? " selected" : "") + '>' + LM.escapeHtml(dayTypeDef(k).label) + '</option>'; }).join("") +
        '</select></div>' +
      '</div>' +
      '<p class="text-sm" id="demSummary"></p>' +
      '<div class="table-wrap"><table><thead><tr>' +
        '<th>Livreur</th><th>Date de la demande</th><th>Type</th><th>Jours concernés</th><th>Motif</th><th></th>' +
      '</tr></thead><tbody id="demBody"></tbody></table></div>';

    document.getElementById("btnNewDemande").addEventListener("click", function () { openDemandeForm(null); });
    document.getElementById("hdq").addEventListener("input", function (e) { histFilters.q = e.target.value; renderRows(); });
    document.getElementById("hdType").addEventListener("change", function (e) { histFilters.type = e.target.value; renderRows(); });

    renderRows();

    function renderRows() {
      var q = DB.normalizeStr(histFilters.q);
      var rows = DB.list("demandesAbsence").filter(function (d) {
        if (histFilters.type && d.type !== histFilters.type) return false;
        if (q) {
          var l = DB.get("livreurs", d.livreurId);
          var hay = DB.normalizeStr((l ? DB.livreurNomComplet(l) : "") + " " + (d.motif || ""));
          if (hay.indexOf(q) === -1) return false;
        }
        return true;
      }).sort(function (a, b) { return (b.dateDemande || "").localeCompare(a.dateDemande || ""); });

      var totalJours = rows.reduce(function (a, d) { return a + ((d.jours || []).length); }, 0);
      document.getElementById("demSummary").textContent = rows.length + " demande(s) — " + totalJours + " jour(s) au total";

      var tbody = document.getElementById("demBody");
      if (!rows.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="6">Aucune demande enregistrée.</td></tr>'; return; }

      tbody.innerHTML = rows.map(function (d) {
        var l = DB.get("livreurs", d.livreurId);
        return '<tr>' +
          '<td><strong>' + LM.escapeHtml(l ? DB.livreurNomComplet(l) : "Livreur supprimé") + '</strong></td>' +
          '<td class="text-sm">' + DB.fmtDate(d.dateDemande) + '</td>' +
          '<td>' + typeBadgeHtml(d.type) + '</td>' +
          '<td class="text-sm">' + formatJoursCompact(d.jours) + '</td>' +
          '<td class="text-sm">' + (d.motif ? LM.escapeHtml(d.motif) : '<span class="text-faint">—</span>') + '</td>' +
          '<td class="actions">' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-edit="' + d.id + '" title="Modifier">' + LM.icon("edit") + '</button>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-del="' + d.id + '" title="Supprimer">' + LM.icon("trash") + '</button>' +
          '</td>' +
        '</tr>';
      }).join("");

      tbody.querySelectorAll("[data-edit]").forEach(function (btn) {
        btn.addEventListener("click", function () { openDemandeForm(DB.get("demandesAbsence", btn.getAttribute("data-edit"))); });
      });
      tbody.querySelectorAll("[data-del]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var id = btn.getAttribute("data-del");
          var dDel = DB.get("demandesAbsence", id);
          var lDel = dDel ? DB.get("livreurs", dDel.livreurId) : null;
          LM.confirmDialog("Supprimer cette demande ? Les jours déjà générés dans le planning ne seront pas modifiés rétroactivement.", function () {
            DB.remove("demandesAbsence", id);
            DB.logHistorique("Planning", "suppression", "Suppression demande d'absence : " + (lDel ? DB.livreurNomComplet(lDel) : "livreur inconnu"));
            LM.toast("Demande supprimée.", "success");
            renderRows();
          });
        });
      });
    }

  }

  // ------------------------------------------------------------------
  // Formulaire de demande d'absence (créer/modifier). Fonction de niveau module afin d'être
  // réutilisable depuis l'onglet Historique et depuis la fenêtre récapitulative d'un livreur
  // (onglet Planning, clic sur le nom d'un livreur). `presetLivreurId` pré-sélectionne le
  // livreur lorsqu'on ouvre le formulaire depuis sa fiche.
  // Présentation identique au pop-up « Saisie manuelle » d'Analyse : onglets (un par type d'absence),
  // recherche de livreur à gauche, jours d'absence du livreur sélectionné à droite.
  // ------------------------------------------------------------------
  function openDemandeForm(existing, presetLivreurId) {
    var isEdit = !!existing;
    var typeKeys = motifTypeKeys();
    // Brouillon : un onglet par type d'absence ; dans chaque onglet, des livreurs, chacun avec ses
    // jours et son motif. Chaque (type, livreur) donne UNE demande d'absence à l'enregistrement.
    var tabs = [];
    var activeType = null;
    var activeLiv = {}; // type -> livreurId sélectionné
    var dateDemande = existing ? (existing.dateDemande || DB.todayISO()) : DB.todayISO();
    var addTypeOpen = false;
    var pendingRm = null;
    var modalEl = null;

    if (existing) {
      tabs.push({ type: existing.type, livreurs: [{ livreurId: existing.livreurId, jours: (existing.jours || []).slice().sort(), motif: existing.motif || "" }] });
      activeType = existing.type;
      activeLiv[existing.type] = existing.livreurId;
    } else {
      var t0 = typeKeys[0] || "";
      tabs.push({ type: t0, livreurs: presetLivreurId ? [{ livreurId: presetLivreurId, jours: [], motif: "" }] : [] });
      activeType = t0;
      if (presetLivreurId) activeLiv[t0] = presetLivreurId;
    }

    function q(sel) { return modalEl.querySelector(sel); }
    function findTab(type) { for (var i = 0; i < tabs.length; i++) { if (tabs[i].type === type) return tabs[i]; } return null; }
    function curTab() { return findTab(activeType); }
    function findLiv(tab, id) { if (!tab) return null; for (var i = 0; i < tab.livreurs.length; i++) { if (tab.livreurs[i].livreurId === id) return tab.livreurs[i]; } return null; }
    function curLiv() { var t = curTab(); return t ? findLiv(t, activeLiv[t.type]) : null; }
    function dayLabel(iso) { return new Date(iso + "T00:00:00").toLocaleDateString("fr-FR", { weekday: "short" }) + " " + DB.fmtDate(iso); }
    function plural(n, w) { return n + " " + w + (n > 1 ? "s" : ""); }
    function periodsOf(jours) {
      var out = [];
      jours.slice().sort().forEach(function (j) {
        var last = out[out.length - 1];
        if (last && addDaysIso(last.fin, 1) === j) { last.fin = j; last.list.push(j); }
        else out.push({ debut: j, fin: j, list: [j] });
      });
      return out;
    }
    function typeColor(type) { var d = dayTypeDef(type); return d.color || "#9aa1b1"; }

    // Solde de CP / RTT du livreur (si suivi) : restant aujourd'hui puis après cette demande.
    function soldeInfo(lv, type) {
      if (type !== "cp" && type !== "rtt") return null;
      var l = DB.get("livreurs", lv.livreurId);
      if (!l) return null;
      var year = lv.jours.length ? Number(lv.jours[0].slice(0, 4)) : new Date().getFullYear();
      var t = DB.soldeConges(l, year)[type];
      if (!t || !t.suivi) return null;
      var net = lv.jours.filter(function (j) {
        if (Number(j.slice(0, 4)) !== year || !DB.livreurEmbaucheLe(l, j)) return false;
        var e = DB.planningEntreeFor(l.id, j);
        return !(e && e.type === type); // un jour déjà posé dans ce type est déjà décompté
      }).length;
      return { restant: t.restant, apres: t.restant - net, year: year };
    }

    LM.openModal({
      title: isEdit ? "Modifier la demande d'absence" : "Nouvelle demande d'absence",
      bodyHtml:
        '<div class="sm-tabs dm-tabs" id="dmTabs"></div>' +
        '<div id="dmAddPanel"></div>' +
        '<div id="dmBody"></div>',
      footerHtml:
        '<span class="sm-summary" id="dmSummary"></span>' +
        (isEdit ? '<button type="button" class="btn btn-danger" id="dmDelete">Supprimer</button>' : '') +
        '<button type="button" class="btn btn-secondary" id="dmCancel">Annuler</button>' +
        '<button type="button" class="btn btn-primary" id="dmSave">' + LM.icon("check") + ' ' + (isEdit ? "Enregistrer" : "Créer la demande") + '</button>',
      onMount: function (modal) {
        modalEl = modal;
        modal.classList.add("modal-saisie");
        renderAll();
        q("#dmCancel").addEventListener("click", LM.closeModal);
        q("#dmSave").addEventListener("click", save);
        if (isEdit) {
          q("#dmDelete").addEventListener("click", function () {
            LM.confirmDialog("Supprimer définitivement cette demande ?", function () {
              DB.remove("demandesAbsence", existing.id);
              var lDel = DB.get("livreurs", existing.livreurId);
              DB.logHistorique("Planning", "suppression", "Suppression demande d'absence : " + (lDel ? DB.livreurNomComplet(lDel) : "livreur inconnu"));
              LM.toast("Demande supprimée.", "success");
              render(document.getElementById("content"));
            });
          });
        }
      }
    });

    // ---------------------------------------------------------------- rendu
    function renderAll() { renderTabs(); renderAddPanel(); renderBody(); renderSummary(); }

    function totals() {
      var t = { dem: 0, jours: 0 };
      tabs.forEach(function (tab) { tab.livreurs.forEach(function (lv) { if (lv.jours.length) { t.dem++; t.jours += lv.jours.length; } }); });
      return t;
    }

    function renderSummary() {
      var t = totals();
      q("#dmSummary").innerHTML = t.dem
        ? '<strong>' + plural(t.dem, "demande") + '</strong> · <strong>' + plural(t.jours, "jour") + '</strong> d\'absence'
        : 'Aucun jour sélectionné pour le moment';
      var btn = q("#dmSave");
      btn.disabled = !t.dem || !typeKeys.length;
    }

    function renderTabs() {
      var el = q("#dmTabs");
      el.innerHTML = tabs.map(function (tab) {
        var n = tab.livreurs.length;
        var active = tab.type === activeType;
        var armed = pendingRm === "t:" + tab.type;
        var rm = locked() ? "" : (armed
          ? '<button type="button" class="sm-tab-x sm-tab-x-confirm" data-dmrmtab="' + tab.type + '">Supprimer ?</button>'
          : '<button type="button" class="sm-tab-x" data-dmrmtab="' + tab.type + '" title="Retirer ce type">' + LM.icon("close") + '</button>');
        return '<div class="sm-tab' + (active ? ' active' : '') + '">' +
          '<button type="button" class="sm-tab-main dm-tab-main" data-dmtab="' + tab.type + '"><span class="dm-dot" style="background:' + LM.escapeHtml(typeColor(tab.type)) + ';"></span>' + LM.escapeHtml(tab.type ? dayTypeDef(tab.type).label : "Aucun type") +
          (n ? ' <span class="sm-tab-n">' + n + '</span>' : '') + '</button>' + rm + '</div>';
      }).join("") +
        (locked() ? '' : '<button type="button" class="btn btn-secondary btn-sm" id="dmAddType">' + LM.icon("plus") + ' Ajouter un type</button>') +
        '<div class="dm-date-demande"><label for="dmDateDemande">Date de la demande</label><input type="date" id="dmDateDemande" value="' + LM.escapeHtml(dateDemande) + '" /></div>';

      el.querySelectorAll("[data-dmtab]").forEach(function (b) {
        b.addEventListener("click", function () { activeType = b.getAttribute("data-dmtab"); pendingRm = null; renderAll(); });
      });
      el.querySelectorAll("[data-dmrmtab]").forEach(function (b) {
        b.addEventListener("click", function () {
          var type = b.getAttribute("data-dmrmtab");
          var tab = findTab(type);
          if (!tab) return;
          var hasData = tab.livreurs.length > 0;
          if (hasData && pendingRm !== "t:" + type) { pendingRm = "t:" + type; renderTabs(); return; }
          tabs = tabs.filter(function (x) { return x.type !== type; });
          if (!tabs.length) tabs.push({ type: typeKeys[0] || "", livreurs: [] });
          if (activeType === type) activeType = tabs[0].type;
          pendingRm = null;
          renderAll();
        });
      });
      var add = el.querySelector("#dmAddType");
      if (add) add.addEventListener("click", function () { addTypeOpen = !addTypeOpen; renderAddPanel(); });
      el.querySelector("#dmDateDemande").addEventListener("change", function (e) { dateDemande = e.target.value || DB.todayISO(); });
    }

    function renderAddPanel() {
      var el = q("#dmAddPanel");
      if (!addTypeOpen) { el.innerHTML = ""; return; }
      var left = typeKeys.filter(function (k) { return !findTab(k); });
      el.innerHTML = '<div class="date-picker-panel sm-addpanel"><div class="cl-ent-filter" style="margin-top:0;">' +
        (left.length
          ? '<span class="cl-ent-filter-label">Choisir un type d\'absence :</span>' + left.map(function (k) {
              return '<button type="button" class="cl-chip" data-dmaddtype="' + k + '"><span class="dm-dot" style="background:' + LM.escapeHtml(typeColor(k)) + ';"></span>' + LM.escapeHtml(dayTypeDef(k).label) + '</button>';
            }).join("")
          : '<span class="text-sm text-faint">Tous les types d\'absence sont déjà ouverts.</span>') +
        '</div></div>';
      el.querySelectorAll("[data-dmaddtype]").forEach(function (b) {
        b.addEventListener("click", function () {
          var k = b.getAttribute("data-dmaddtype");
          if (!findTab(k)) tabs.push({ type: k, livreurs: [] });
          activeType = k; addTypeOpen = false; pendingRm = null;
          renderAll();
        });
      });
    }

    function locked() { return isEdit; }

    function renderBody() {
      var tab = curTab();
      var body = q("#dmBody");
      if (!typeKeys.length && !isEdit) {
        body.innerHTML = '<div class="sm-empty">Aucun type d\'absence n\'est défini.<br />Ajoutez-en depuis la page <strong>Annexes</strong> pour créer une demande.</div>';
        return;
      }
      body.innerHTML =
        '<div class="sm-cols">' +
          '<div class="sm-col">' +
            '<label class="sm-label">Livreurs <span class="sm-label-sub">— ' + LM.escapeHtml(dayTypeDef(tab.type).label) + '</span></label>' +
            '<div class="sm-search"><span class="sm-search-ic">' + LM.icon("search") + '</span><input type="text" class="sm-input" id="dmLivSearch" placeholder="' + (locked() ? "Livreur de la demande" : "Rechercher un livreur…") + '" autocomplete="off"' + (locked() ? ' disabled' : '') + ' /><div class="sm-drop" id="dmLivDrop" hidden></div></div>' +
            '<div class="sm-frame" id="dmLivFrame"></div>' +
          '</div>' +
          '<div class="sm-col" id="dmRight"></div>' +
        '</div>';
      renderLivFrame();
      renderRight();
      if (!locked()) LM.searchDrop(q("#dmLivSearch"), q("#dmLivDrop"), livItems, pickLivreur);
    }

    function renderLivFrame() {
      var tab = curTab();
      var frame = q("#dmLivFrame");
      if (!frame || !tab) return;
      if (!tab.livreurs.length) {
        frame.innerHTML = '<div class="sm-empty">Aucun livreur pour ce type d\'absence.<br />Recherchez un livreur ci-dessus pour l\'ajouter.</div>';
        return;
      }
      var activeId = activeLiv[tab.type];
      frame.innerHTML = tab.livreurs.map(function (lv) {
        var l = DB.get("livreurs", lv.livreurId);
        var name = l ? DB.livreurNomComplet(l) : "Livreur supprimé";
        var meta = lv.jours.length ? plural(lv.jours.length, "jour") + " d'absence" : "Aucun jour";
        var so = soldeInfo(lv, tab.type);
        var armed = pendingRm === "l:" + lv.livreurId;
        return '<div class="sm-liv' + (lv.livreurId === activeId ? ' active' : '') + (lv.jours.length ? '' : ' sm-liv-empty') + '" data-dmliv="' + lv.livreurId + '" tabindex="0" role="button">' +
          '<div class="sm-liv-main"><span class="sm-liv-name">' + LM.escapeHtml(name) + '</span><span class="sm-liv-meta">' + meta + '</span>' +
          (so ? '<span class="badge ' + (so.apres < 0 ? 'badge-danger' : 'badge-info') + ' sm-liv-warn" title="Solde ' + so.year + ' : ' + so.restant + ' j restant(s), ' + so.apres + ' j après cette demande">Solde ' + LM.escapeHtml(dayTypeDef(tab.type).short) + ' : ' + so.restant + ' j' + (so.apres !== so.restant ? ' → ' + so.apres + ' j' : '') + '</span>' : '') + '</div>' +
          (locked() ? '' : (armed
            ? '<button type="button" class="sm-x sm-x-confirm" data-dmlivrm="' + lv.livreurId + '">Retirer ?</button>'
            : '<button type="button" class="sm-x" data-dmlivrm="' + lv.livreurId + '" title="Retirer ce livreur">' + LM.icon("close") + '</button>')) +
          '</div>';
      }).join("");
      frame.querySelectorAll("[data-dmliv]").forEach(function (card) {
        function select() { activeLiv[tab.type] = card.getAttribute("data-dmliv"); pendingRm = null; renderLivFrame(); renderRight(); }
        card.addEventListener("click", select);
        card.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(); } });
      });
      frame.querySelectorAll("[data-dmlivrm]").forEach(function (b) {
        b.addEventListener("click", function (e) {
          e.stopPropagation();
          var id = b.getAttribute("data-dmlivrm");
          var lv = findLiv(tab, id);
          if (!lv) return;
          if (lv.jours.length && pendingRm !== "l:" + id) { pendingRm = "l:" + id; renderLivFrame(); return; }
          tab.livreurs = tab.livreurs.filter(function (x) { return x.livreurId !== id; });
          if (activeLiv[tab.type] === id) activeLiv[tab.type] = tab.livreurs.length ? tab.livreurs[0].livreurId : null;
          pendingRm = null;
          renderLivFrame(); renderRight(); renderTabs(); renderSummary();
        });
      });
    }

    function livItems() {
      var tab = curTab();
      if (!tab) return [];
      return DB.list("livreurs").filter(function (l) { return l.statut !== "inactif" && !findLiv(tab, l.id); }).map(function (l) {
        var ents = (Array.isArray(l.entrepotIds) ? l.entrepotIds : []).map(function (id) { return DB.entrepotNom(id); }).filter(Boolean);
        return { id: l.id, label: DB.livreurNomComplet(l), sub: ents.join(", ") };
      }).sort(function (a, b) { return a.label.localeCompare(b.label, "fr"); });
    }

    function pickLivreur(item) {
      var tab = curTab();
      if (!tab) return;
      tab.livreurs.push({ livreurId: item.id, jours: [], motif: "" });
      activeLiv[tab.type] = item.id;
      pendingRm = null;
      q("#dmLivSearch").value = "";
      renderLivFrame(); renderRight(); renderTabs(); renderSummary();
      var one = q("#dmDateOne");
      if (one) one.focus();
    }

    // ---------------------------------------------------------------- partie droite : jours du livreur
    function renderRight() {
      var tab = curTab();
      var lv = curLiv();
      var host = q("#dmRight");
      if (!host || !tab) return;
      if (!lv) {
        host.innerHTML = '<label class="sm-label">Jours d\'absence</label><div class="sm-frame"><div class="sm-empty">' + (tab.livreurs.length ? 'Cliquez sur un livreur dans le cadre de gauche<br />pour saisir ses jours d\'absence.' : 'Ajoutez un livreur à gauche pour commencer.') + '</div></div>';
        return;
      }
      var l = DB.get("livreurs", lv.livreurId);
      var tomorrow = lv.jours.length ? addDaysIso(lv.jours[lv.jours.length - 1], 1) : DB.todayISO();
      host.innerHTML =
        '<label class="sm-label">Jours d\'absence <span class="sm-label-sub">— ' + LM.escapeHtml(l ? DB.livreurNomComplet(l) : "Livreur supprimé") + '</span></label>' +
        '<div class="date-picker-panel dm-adder">' +
          '<div class="dm-adder-row">' +
            '<div class="field mb-0" style="flex:0 0 150px;"><label>Un jour</label><input type="date" id="dmDateOne" value="' + tomorrow + '" /></div>' +
            '<div class="field mb-0"><button type="button" class="btn btn-secondary btn-sm" id="dmDateOneBtn">' + LM.icon("plus") + ' Ajouter</button></div>' +
            '<div class="sm-sep"></div>' +
            '<div class="field mb-0" style="flex:0 0 140px;"><label>Du</label><input type="date" id="dmFrom" /></div>' +
            '<div class="field mb-0" style="flex:0 0 140px;"><label>Au</label><input type="date" id="dmTo" /></div>' +
            '<div class="field mb-0"><div class="checkbox-row" style="height:38px;"><input type="checkbox" id="dmSkipSun" checked /><label for="dmSkipSun">Sans dimanches</label></div></div>' +
            '<div class="field mb-0"><button type="button" class="btn btn-secondary btn-sm" id="dmRangeBtn">' + LM.icon("plus") + ' Ajouter la période</button></div>' +
          '</div>' +
        '</div>' +
        '<div class="sm-frame dm-frame" id="dmFrame"></div>' +
        '<div class="dm-foot">' +
          '<div class="field mb-0" style="flex:1;"><label>Motif <span class="text-faint" style="font-weight:500;">(optionnel)</span></label><input type="text" id="dmMotif" value="' + LM.escapeHtml(lv.motif || "") + '" placeholder="ex : Congés d\'été, RDV médical…" /></div>' +
          (tab.livreurs.length > 1 && !locked() ? '<button type="button" class="btn btn-secondary btn-sm" id="dmCopy" title="Ajoute ces jours (et le motif s\'il est vide) aux autres livreurs de cet onglet">' + LM.icon("copy") + ' Copier vers les autres livreurs</button>' : '') +
        '</div>';
      renderFrame();

      q("#dmDateOneBtn").addEventListener("click", function () {
        var v = q("#dmDateOne").value;
        if (!v) { LM.toast("Choisissez un jour.", "danger"); return; }
        if (lv.jours.indexOf(v) !== -1) { LM.toast("Ce jour est déjà dans la liste.", "info"); return; }
        lv.jours.push(v); lv.jours.sort();
        afterDaysChange();
        var one = q("#dmDateOne"); if (one) one.value = addDaysIso(v, 1);
      });
      q("#dmRangeBtn").addEventListener("click", function () {
        var s = q("#dmFrom").value, e = q("#dmTo").value;
        if (!s || !e || s > e) { LM.toast("Période invalide.", "danger"); return; }
        var skip = q("#dmSkipSun").checked, cur = s, added = 0, guard = 0;
        while (cur <= e && guard < 400) {
          var isSunday = new Date(cur + "T00:00:00").getDay() === 0;
          if (!(skip && isSunday) && lv.jours.indexOf(cur) === -1) { lv.jours.push(cur); added++; }
          cur = addDaysIso(cur, 1); guard++;
        }
        lv.jours.sort();
        afterDaysChange();
        LM.toast(added ? plural(added, "jour") + " ajouté" + (added > 1 ? "s" : "") + "." : "Aucun nouveau jour (déjà présents ou dimanches exclus).", added ? "success" : "info");
      });
      q("#dmMotif").addEventListener("input", function (e) { lv.motif = e.target.value; });
      var copy = q("#dmCopy");
      if (copy) copy.addEventListener("click", function () {
        if (!lv.jours.length) { LM.toast("Ajoutez d'abord des jours à ce livreur.", "info"); return; }
        var n = 0;
        tab.livreurs.forEach(function (other) {
          if (other === lv) return;
          lv.jours.forEach(function (j) { if (other.jours.indexOf(j) === -1) other.jours.push(j); });
          other.jours.sort();
          if (!other.motif && lv.motif) other.motif = lv.motif;
          n++;
        });
        renderLivFrame(); renderTabs(); renderSummary();
        LM.toast("Jours copiés vers " + plural(n, "autre livreur") + ".", "success");
      });
    }

    function afterDaysChange() { renderFrame(); renderLivFrame(); renderTabs(); renderSummary(); }

    // Cadre des jours : une carte par période (jours consécutifs regroupés), avec avertissements.
    function renderFrame() {
      var tab = curTab(), lv = curLiv();
      var frame = q("#dmFrame");
      if (!frame || !lv) return;
      var l = DB.get("livreurs", lv.livreurId);
      if (!lv.jours.length) { frame.innerHTML = '<div class="sm-empty">Aucun jour pour ce livreur.<br />Ajoutez un jour ou une période ci-dessus.</div>'; return; }
      frame.innerHTML = periodsOf(lv.jours).map(function (p, i) {
        var n = p.list.length;
        var titre = n === 1 ? dayLabel(p.debut) : 'Du ' + dayLabel(p.debut) + ' au ' + dayLabel(p.fin);
        var avant = 0, ecrase = 0;
        p.list.forEach(function (j) {
          if (l && !DB.livreurEmbaucheLe(l, j)) { avant++; return; }
          var e = l ? DB.planningEntreeFor(l.id, j) : null;
          if (e && e.type !== "travail" && e.type !== "repos" && e.type !== tab.type) ecrase++;
        });
        return '<div class="sm-ent dm-per"><div class="sm-ent-head" style="margin:0;"><div><span class="sm-ent-name">' + LM.escapeHtml(titre) + '</span>' +
          '<span class="badge badge-info sm-ent-dup">' + plural(n, "jour") + '</span>' +
          (avant ? '<span class="badge badge-warning sm-ent-dup" title="Ces jours sont antérieurs à l\'embauche : ils ne seront pas ajoutés au planning">' + avant + ' avant embauche</span>' : '') +
          (ecrase ? '<span class="badge badge-warning sm-ent-dup" title="Une autre absence est déjà posée sur ces jours du planning : elle sera remplacée">' + ecrase + ' remplace' + (ecrase > 1 ? 'nt' : '') + ' une autre absence</span>' : '') +
          '</div><button type="button" class="sm-x" data-dmrmper="' + i + '" title="Retirer cette période">' + LM.icon("close") + '</button></div></div>';
      }).join("");
      var pers = periodsOf(lv.jours);
      frame.querySelectorAll("[data-dmrmper]").forEach(function (b) {
        b.addEventListener("click", function () {
          var p = pers[Number(b.getAttribute("data-dmrmper"))];
          if (!p) return;
          lv.jours = lv.jours.filter(function (j) { return p.list.indexOf(j) === -1; });
          afterDaysChange();
        });
      });
    }

    // ---------------------------------------------------------------- enregistrement
    function save() {
      var jobs = [], seen = {};
      for (var i = 0; i < tabs.length; i++) {
        var tab = tabs[i];
        for (var j = 0; j < tab.livreurs.length; j++) {
          var lv = tab.livreurs[j];
          var l = DB.get("livreurs", lv.livreurId);
          var name = l ? DB.livreurNomComplet(l) : "Livreur supprimé";
          if (!lv.jours.length) {
            activeType = tab.type; activeLiv[tab.type] = lv.livreurId; renderAll();
            LM.toast(name + " n'a aucun jour pour « " + dayTypeDef(tab.type).label + " » : ajoutez-en ou retirez ce livreur.", "danger");
            return;
          }
          for (var k = 0; k < lv.jours.length; k++) {
            var key = lv.livreurId + "|" + lv.jours[k];
            if (seen[key]) {
              activeType = tab.type; activeLiv[tab.type] = lv.livreurId; renderAll();
              LM.toast(name + " a déjà le " + DB.fmtDate(lv.jours[k]) + " dans le type « " + dayTypeDef(seen[key]).label + " » : un jour ne peut avoir qu'un seul type d'absence.", "danger");
              return;
            }
            seen[key] = tab.type;
          }
          jobs.push({ type: tab.type, lv: lv, livreur: l });
        }
      }
      if (!jobs.length) { LM.toast("Ajoutez au moins un livreur et un jour.", "danger"); return; }
      var toUpsert = [], nbIgnores = 0, created = 0;
      jobs.forEach(function (job) {
        var payload = { livreurId: job.lv.livreurId, dateDemande: dateDemande || DB.todayISO(), type: job.type, jours: job.lv.jours.slice().sort(), motif: (job.lv.motif || "").toString().trim() };
        if (isEdit) DB.update("demandesAbsence", existing.id, payload); else DB.add("demandesAbsence", payload);
        created++;
        DB.logHistorique("Planning", isEdit ? "modification" : "ajout", (isEdit ? "Modification" : "Ajout") + " demande d'absence : " + (job.livreur ? DB.livreurNomComplet(job.livreur) : "livreur inconnu") + " (" + dayTypeDef(payload.type).label + ", " + plural(payload.jours.length, "jour") + ")");
        payload.jours.forEach(function (d) {
          if (job.livreur && !DB.livreurEmbaucheLe(job.livreur, d)) { nbIgnores++; return; }
          toUpsert.push({ livreurId: payload.livreurId, date: d, patch: { type: payload.type, heureDebut: "", heureFin: "", pauseDuree: 0, commentaire: payload.motif || "", fromDemande: true } });
        });
      });
      // La demande met aussitôt à jour les cases du planning concernées (jours antérieurs à
      // l'embauche exclus), sans attendre « Proposer planning ».
      var result = DB.bulkUpsertPlanningEntree(toUpsert);
      if (!result.saved) {
        LM.toast("La demande n'a pas pu être enregistrée (espace de stockage local insuffisant). Libérez de l'espace puis réessayez.", "danger");
        return;
      }
      LM.toast((created > 1 ? created + " demandes enregistrées" : "Demande enregistrée") + " et planning mis à jour pour " + plural(toUpsert.length, "jour") + "." +
        (nbIgnores ? " " + plural(nbIgnores, "jour") + " antérieur" + (nbIgnores > 1 ? "s" : "") + " à l'embauche ignoré" + (nbIgnores > 1 ? "s" : "") + " dans le planning." : ""), "success");
      LM.closeModal();
      render(document.getElementById("content"));
    }
  }

  // ------------------------------------------------------------------
  // Fenêtre récapitulative d'un livreur : ouverte au clic sur son nom dans la grille du
  // Planning. Onglet "Récapitulatif" (heures/jours travaillés et heures supplémentaires sur
  // une période donnée) et onglet "Demandes faites" (historique filtré sur ce livreur).
  // ------------------------------------------------------------------
  function firstOfMonth(iso) {
    return iso.slice(0, 8) + "01";
  }

  function dureeHeures(entry) {
    if (!entry || !entry.heureDebut || !entry.heureFin) return 0;
    var toMin = function (s) {
      var p = s.split(":");
      return (Number(p[0]) || 0) * 60 + (Number(p[1]) || 0);
    };
    var mins = toMin(entry.heureFin) - toMin(entry.heureDebut);
    if (mins < 0) mins += 24 * 60;
    mins -= (entry.pauseDuree || 0);
    return Math.max(0, mins) / 60;
  }

  // Calcule, pour un livreur et une période donnée, les heures/jours travaillés, la
  // répartition par type de journée et le détail des heures supplémentaires semaine par
  // semaine (au-delà du seuil `joursAvantHeuresSup` des réglages planning).
  function computeRecap(livreurId, startIso, endIso) {
    var reglages = DB.getPlanningReglages();
    var seuil = reglages.joursAvantHeuresSup;
    if (seuil === undefined || seuil === null || isNaN(seuil)) seuil = 5;

    var livRecap = DB.get("livreurs", livreurId);
    var entries = DB.list("planningEntrees").filter(function (e) {
      return e.livreurId === livreurId && e.date >= startIso && e.date <= endIso && DB.livreurEmbaucheLe(livRecap, e.date);
    }).sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });

    var counts = {};
    allTypeKeys().forEach(function (k) { counts[k] = 0; });
    var heuresTotal = 0;
    var weeksMap = {};

    entries.forEach(function (e) {
      // Compte aussi les entrées dont le type aurait depuis été supprimé de la liste de
      // référence (Annexes) : leurs jours restent visibles dans la répartition (libellé "Type
      // supprimé" via dayTypeDef), plutôt que de disparaître silencieusement du récapitulatif.
      if (counts[e.type] === undefined) counts[e.type] = 0;
      counts[e.type]++;
      if (e.type === "travail") {
        var h = dureeHeures(e);
        heuresTotal += h;
        var wk = mondayOf(e.date);
        if (!weeksMap[wk]) weeksMap[wk] = { weekStart: wk, weekEnd: addDaysIso(wk, 6), jours: [] };
        weeksMap[wk].jours.push({ date: e.date, heures: h });
      }
    });

    var weeks = Object.keys(weeksMap).sort().map(function (wk) {
      var w = weeksMap[wk];
      w.jours.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
      var joursTravail = w.jours.length;
      var joursSup = Math.max(0, joursTravail - seuil);
      var heuresSemaine = w.jours.reduce(function (a, j) { return a + j.heures; }, 0);
      var heuresSup = 0;
      for (var i = joursTravail - joursSup; i < joursTravail; i++) heuresSup += w.jours[i].heures;
      return {
        weekStart: w.weekStart, weekEnd: w.weekEnd,
        joursTravail: joursTravail, joursSup: joursSup,
        heures: heuresSemaine, heuresSup: heuresSup
      };
    });

    var joursSupTotal = weeks.reduce(function (a, w) { return a + w.joursSup; }, 0);
    var heuresSupTotal = weeks.reduce(function (a, w) { return a + w.heuresSup; }, 0);

    return {
      seuil: seuil,
      counts: counts,
      heuresTotal: heuresTotal,
      joursSupTotal: joursSupTotal,
      heuresSupTotal: heuresSupTotal,
      weeks: weeks
    };
  }

  function openLivreurSummaryModal(livreur) {
    var todayIso = DB.todayISO();
    var recapRange = { start: firstOfMonth(todayIso), end: todayIso };

    LM.openModal({
      title: LM.escapeHtml(DB.livreurNomComplet(livreur)),
      wide: true,
      bodyHtml:
        '<div class="tabs">' +
          '<button class="tab-btn active" data-ltab="recap">Récapitulatif</button>' +
          '<button class="tab-btn" data-ltab="demandes">Demandes faites</button>' +
        '</div>' +
        '<div id="lpanelRecap" class="tab-panel active"></div>' +
        '<div id="lpanelDemandes" class="tab-panel"></div>',
      footerHtml: '<button class="btn btn-secondary" id="closeLivBtn">Fermer</button>',
      onMount: function (modal) {
        modal.querySelector("#closeLivBtn").addEventListener("click", LM.closeModal);
        modal.querySelectorAll("[data-ltab]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            modal.querySelectorAll("[data-ltab]").forEach(function (b) { b.classList.remove("active"); });
            modal.querySelectorAll(".tab-panel").forEach(function (p) { p.classList.remove("active"); });
            btn.classList.add("active");
            var key = btn.getAttribute("data-ltab");
            modal.querySelector(key === "recap" ? "#lpanelRecap" : "#lpanelDemandes").classList.add("active");
          });
        });

        renderRecapPanel();
        renderDemandesPanel();

        function renderRecapPanel() {
          var panel = modal.querySelector("#lpanelRecap");
          var recap = computeRecap(livreur.id, recapRange.start, recapRange.end);
          panel.innerHTML =
            '<div class="form-row" style="margin-top:10px;align-items:flex-end;">' +
              '<div class="field mb-0"><label>Du</label><input type="date" id="recapStart" value="' + recapRange.start + '" /></div>' +
              '<div class="field mb-0"><label>Au</label><input type="date" id="recapEnd" value="' + recapRange.end + '" /></div>' +
              '<div class="field mb-0"><button type="button" class="btn btn-secondary btn-sm" id="btnRecapGo">Actualiser</button></div>' +
            '</div>' +
            '<div class="grid grid-4" style="margin:14px 0;">' +
              kpi("check", "Heures travaillées", (Math.round(recap.heuresTotal * 10) / 10) + " h") +
              kpi("calendar", "Jours travaillés", DB.fmtNum(recap.counts.travail || 0)) +
              kpi("alert", "Jours heures sup.", DB.fmtNum(recap.joursSupTotal)) +
              kpi("wand", "Heures sup.", (Math.round(recap.heuresSupTotal * 10) / 10) + " h") +
            '</div>' +
            '<p class="text-sm text-faint">Seuil courant : au-delà de ' + recap.seuil + ' jour(s) travaillés sur une même semaine (lundi à dimanche), les jours suivants sont comptés comme heures supplémentaires.</p>' +
            '<h4 style="margin-top:18px;">Répartition par type de journée</h4>' +
            '<div class="table-wrap"><table><thead><tr><th>Type</th><th>Jours</th></tr></thead><tbody>' +
              allTypeKeys().map(function (k) {
                return '<tr><td>' + typeBadgeHtml(k) + '</td><td>' + DB.fmtNum(recap.counts[k] || 0) + '</td></tr>';
              }).join("") +
              // Types depuis supprimés de la liste de référence, mais encore présents sur des
              // jours de cette période : on les affiche aussi plutôt que de les faire disparaître.
              Object.keys(recap.counts).filter(function (k) { return allTypeKeys().indexOf(k) === -1 && recap.counts[k] > 0; }).map(function (k) {
                return '<tr><td>' + typeBadgeHtml(k) + '</td><td>' + DB.fmtNum(recap.counts[k]) + '</td></tr>';
              }).join("") +
            '</tbody></table></div>' +
            '<h4 style="margin-top:18px;">Détail par semaine</h4>' +
            (recap.weeks.length ?
              '<div class="table-wrap"><table><thead><tr><th>Semaine</th><th>Jours travaillés</th><th>Heures</th><th>Jours sup.</th><th>Heures sup.</th></tr></thead><tbody>' +
                recap.weeks.map(function (w) {
                  return '<tr>' +
                    '<td class="text-sm">' + DB.fmtDate(w.weekStart) + ' → ' + DB.fmtDate(w.weekEnd) + '</td>' +
                    '<td>' + w.joursTravail + '</td>' +
                    '<td>' + (Math.round(w.heures * 10) / 10) + ' h</td>' +
                    '<td>' + (w.joursSup ? '<span class="badge badge-warning">' + w.joursSup + '</span>' : '—') + '</td>' +
                    '<td>' + (w.heuresSup ? (Math.round(w.heuresSup * 10) / 10) + ' h' : '—') + '</td>' +
                  '</tr>';
                }).join("") +
              '</tbody></table></div>'
              : '<p class="text-faint text-sm">Aucun jour travaillé sur cette période.</p>');

          modal.querySelector("#btnRecapGo").addEventListener("click", function () {
            var s = modal.querySelector("#recapStart").value;
            var e = modal.querySelector("#recapEnd").value;
            if (!s || !e || s > e) { LM.toast("Période invalide.", "danger"); return; }
            recapRange = { start: s, end: e };
            renderRecapPanel();
          });
        }

        function renderDemandesPanel() {
          var panel = modal.querySelector("#lpanelDemandes");
          var rows = DB.list("demandesAbsence").filter(function (d) { return d.livreurId === livreur.id; })
            .sort(function (a, b) { return (b.dateDemande || "").localeCompare(a.dateDemande || ""); });

          panel.innerHTML =
            '<div class="card-header" style="margin-top:10px;"><div><p class="text-sm" style="margin:0;">' + rows.length + ' demande(s) enregistrée(s) pour ce livreur.</p></div>' +
              '<button class="btn btn-primary btn-sm" id="btnNewDemandeLiv">' + LM.icon("plus") + ' Nouvelle demande</button>' +
            '</div>' +
            (rows.length ?
              '<div class="table-wrap"><table><thead><tr><th>Date de la demande</th><th>Type</th><th>Jours concernés</th><th>Motif</th><th></th></tr></thead><tbody>' +
                rows.map(function (d) {
                  return '<tr>' +
                    '<td class="text-sm">' + DB.fmtDate(d.dateDemande) + '</td>' +
                    '<td>' + typeBadgeHtml(d.type) + '</td>' +
                    '<td class="text-sm">' + formatJoursCompact(d.jours) + '</td>' +
                    '<td class="text-sm">' + (d.motif ? LM.escapeHtml(d.motif) : '<span class="text-faint">—</span>') + '</td>' +
                    '<td class="actions"><button class="btn btn-ghost btn-sm btn-icon" data-editdem="' + d.id + '" title="Modifier">' + LM.icon("edit") + '</button></td>' +
                  '</tr>';
                }).join("") +
              '</tbody></table></div>'
              : '<p class="text-faint text-sm">Aucune demande enregistrée pour ce livreur.</p>');

          modal.querySelector("#btnNewDemandeLiv").addEventListener("click", function () {
            openDemandeForm(null, livreur.id);
          });
          panel.querySelectorAll("[data-editdem]").forEach(function (btn) {
            btn.addEventListener("click", function () {
              openDemandeForm(DB.get("demandesAbsence", btn.getAttribute("data-editdem")), livreur.id);
            });
          });
        }
      }
    });
  }

  // ------------------------------------------------------------------
  // Onglet Paramètres planning
  // ------------------------------------------------------------------
  function renderReglagesTab(panel) {
    var r = DB.getPlanningReglages();
    panel.innerHTML =
      '<div class="card-header" style="margin-top:6px;"><div><h3>Paramètres du planning</h3><p class="text-sm">Ces valeurs servent de référence par défaut pour les journées « Travail » et pour la génération automatique via « Proposer planning ».</p></div></div>' +
      '<form id="reglForm" style="max-width:560px;">' +
        '<div class="form-row">' +
          '<div class="field"><label>Heure de début</label><input type="time" name="heureDebut" value="' + LM.escapeHtml(r.heureDebut) + '" /></div>' +
          '<div class="field"><label>Heure de fin</label><input type="time" name="heureFin" value="' + LM.escapeHtml(r.heureFin) + '" /></div>' +
        '</div>' +
        '<div class="checkbox-row" style="margin-bottom:16px;">' +
          '<input type="checkbox" name="dimancheTravaille" id="reglDimanche"' + (r.dimancheTravaille ? " checked" : "") + ' />' +
          '<label for="reglDimanche" style="margin:0;">Le dimanche est travaillé par défaut</label>' +
        '</div>' +
        '<div class="checkbox-row" style="margin-bottom:14px;">' +
          '<input type="checkbox" name="pauseActive" id="reglPauseActive"' + (r.pauseActive ? " checked" : "") + ' />' +
          '<label for="reglPauseActive" style="margin:0;">Inclure une pause dans les journées de travail</label>' +
        '</div>' +
        '<div class="field" id="reglPauseDureeField"' + (!r.pauseActive ? ' style="display:none;"' : '') + '>' +
          '<label>Durée de la pause (minutes)</label><input type="number" name="pauseDuree" min="0" step="5" value="' + r.pauseDuree + '" />' +
        '</div>' +
        '<div class="field">' +
          '<label>Nombre de jours travaillés (par semaine) avant heures supplémentaires</label>' +
          '<input type="number" name="joursAvantHeuresSup" min="0" max="7" step="1" value="' + r.joursAvantHeuresSup + '" />' +
          '<p class="text-sm text-faint" style="margin-top:4px;">Au-delà de ce nombre de jours travaillés sur une même semaine (lundi à dimanche), les jours suivants sont comptés comme heures supplémentaires dans le récapitulatif du livreur.</p>' +
        '</div>' +
        '<h3 style="margin:22px 0 6px;">Congés (par défaut)</h3>' +
        '<div class="form-row">' +
          '<div class="field"><label>Droit annuel de CP (jours)</label><input type="number" name="droitCPDefaut" min="0" max="60" step="0.5" value="' + r.droitCPDefaut + '" /><div class="hint">Modifiable sur la fiche de chaque livreur. Année civile, proratisé l\'année d\'embauche.</div></div>' +
          '<div class="field"><label>Droit annuel de RTT (jours)</label><input type="number" name="droitRTTDefaut" min="0" max="30" step="0.5" value="' + r.droitRTTDefaut + '" /><div class="hint">0 = pas de suivi des RTT.</div></div>' +
        '</div>' +
        '<h3 style="margin:22px 0 6px;">Contrôles du planning</h3>' +
        '<div class="form-row">' +
          '<div class="field"><label>Jours travaillés consécutifs maximum</label><input type="number" name="maxJoursConsecutifs" min="0" max="14" step="1" value="' + r.maxJoursConsecutifs + '" /><div class="hint">0 = pas de contrôle. Au-delà, les cases sont signalées en rouge.</div></div>' +
          '<div class="field"><label>Repos minimum entre deux journées (heures)</label><input type="number" name="reposMinHeures" min="0" max="24" step="0.5" value="' + r.reposMinHeures + '" /><div class="hint">0 = pas de contrôle (11 h = minimum légal courant).</div></div>' +
        '</div>' +
        '<div class="field"><label>Effectif minimum de livreurs présents, par entrepôt</label>' +
          '<div class="eff-min-grid">' + (DB.list("entrepots").length ? DB.list("entrepots").map(function (e) {
            return '<label class="eff-min-row"><span>' + LM.escapeHtml(e.nom) + '</span><input type="number" min="0" step="1" data-effmin="' + e.id + '" value="' + (Number((r.effectifMinimum || {})[e.id]) || "") + '" placeholder="—" /></label>';
          }).join("") : '<span class="text-faint text-sm">Aucun entrepôt.</span>') + '</div>' +
          '<div class="hint">Une alerte s\'affiche dans le planning (et sur le tableau de bord) si moins de livreurs « Travail » sont prévus un jour planifié.</div></div>' +
        '<button type="submit" class="btn btn-primary">Enregistrer les réglages</button>' +
      '</form>';

    var pauseCb = document.getElementById("reglPauseActive");
    pauseCb.addEventListener("change", function () {
      document.getElementById("reglPauseDureeField").style.display = pauseCb.checked ? "block" : "none";
    });

    document.getElementById("reglForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var fd = new FormData(e.target);
      var patch = {
        heureDebut: fd.get("heureDebut") || "08:00",
        heureFin: fd.get("heureFin") || "17:00",
        dimancheTravaille: fd.get("dimancheTravaille") === "on",
        pauseActive: fd.get("pauseActive") === "on",
        pauseDuree: Number(fd.get("pauseDuree")) || 0,
        joursAvantHeuresSup: Math.max(0, Math.min(7, Number(fd.get("joursAvantHeuresSup"))))
      };
      if (!isFinite(patch.joursAvantHeuresSup) || fd.get("joursAvantHeuresSup") === "") patch.joursAvantHeuresSup = 5;
      patch.maxJoursConsecutifs = Math.max(0, Math.min(14, Number(fd.get("maxJoursConsecutifs")) || 0));
      patch.reposMinHeures = Math.max(0, Math.min(24, Number(fd.get("reposMinHeures")) || 0));
      var effMin = {};
      document.querySelectorAll("[data-effmin]").forEach(function (inp) {
        var n = Math.max(0, Math.floor(Number(inp.value) || 0));
        if (n > 0) effMin[inp.getAttribute("data-effmin")] = n;
      });
      patch.effectifMinimum = effMin;
      patch.droitCPDefaut = Math.max(0, Math.min(60, Number(fd.get("droitCPDefaut")) || 0));
      patch.droitRTTDefaut = Math.max(0, Math.min(30, Number(fd.get("droitRTTDefaut")) || 0));
      DB.savePlanningReglages(patch);
      LM.toast("Réglages enregistrés.", "success");
    });
  }

  function kpi(iconName, label, value) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }
})();

/* ==== js/clients.js ==== */
/*! clients.js - Annuaire des clients livrés : liste, fiche détaillée (pop-up à onglets) et
    analyse simple de la liste (répartition, clients les plus touchés par des retards). */
(function () {
  "use strict";

  var searchQuery = "";
  var onlyRisk = false;
  var entFilter = []; // clés d'entrepôts retenues dans le filtre (vide = pas de filtre)

  App.registerPage("clients", { title: "Clients", subtitle: "Annuaire des clients livrés et analyse de la liste", render: render });

  // Nombre de signalements de retard (page Retards) mentionnant ce client.
  function retardsCountForClient(clientId) {
    return DB.list("retards").filter(function (r) { return DB.retardClientIds(r).indexOf(clientId) !== -1; }).length;
  }

  // Client « à risque » : retards répétés sur les 90 derniers jours (3 signalements ou plus) ;
  // « à surveiller » à partir de 2. Calculé une fois pour tous les clients.
  function computeRisks() {
    var today = DB.todayISO(), from = DB.isoAddDays(today, -89);
    var counts = {};
    DB.list("retards").forEach(function (r) {
      var liv = DB.get("livraisons", r.livraisonId);
      if (!liv || liv.date < from || liv.date > today) return;
      DB.retardClientIds(r).forEach(function (id) { counts[id] = (counts[id] || 0) + 1; });
    });
    var out = {};
    Object.keys(counts).forEach(function (id) {
      var n = counts[id];
      if (n >= 3) out[id] = { n: n, niveau: "risque" };
      else if (n === 2) out[id] = { n: n, niveau: "surveille" };
    });
    return out;
  }

  // ------------------------------------------------------------------
  // Doublons : mêmes nom (sans forme juridique ni ponctuation), téléphone ou email.
  // ------------------------------------------------------------------
  function normClientName(n) {
    var x = DB.normalizeStr(n || "").replace(/[^a-z0-9 ]/g, " ");
    x = x.replace(/\b(sarl|sas|sasu|eurl|sa|snc|ets|etablissements|etablissement|societe|ste|la|le|les|l|de|du|des|d)\b/g, " ");
    return x.replace(/\s+/g, " ").trim();
  }

  function findDuplicateGroups(clients) {
    var parent = {};
    clients.forEach(function (c) { parent[c.id] = c.id; });
    function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
    function union(a, b) { var ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; }
    var seen = {};
    function link(key, id) { if (!key) return; if (seen[key]) union(seen[key], id); else seen[key] = id; }
    clients.forEach(function (c) {
      var nn = normClientName(c.nom);
      if (nn) link("n:" + nn, c.id);
      var ph = (c.telephone || "").replace(/\D/g, "");
      if (ph.length >= 8) link("t:" + ph.slice(-9), c.id);
      var em = (c.email || "").trim().toLowerCase();
      if (em) link("e:" + em, c.id);
    });
    var groups = {};
    clients.forEach(function (c) { var r = find(c.id); (groups[r] = groups[r] || []).push(c); });
    return Object.keys(groups).map(function (k) { return groups[k]; }).filter(function (g) { return g.length > 1; });
  }

  // Fusionne des clients doublons dans le client conservé : complète ses champs vides, reporte les
  // signalements de retard sur lui (sans doublon dans un même signalement) puis supprime les doublons.
  function mergeClients(keepId, dupIds) {
    var keep = DB.get("clients", keepId);
    if (!keep) return;
    var patch = {};
    dupIds.forEach(function (id) {
      var d = DB.get("clients", id);
      if (!d) return;
      ["contact", "telephone", "email", "adresse", "codePostal", "ville", "distanceKm"].forEach(function (f) {
        if (!(patch[f] || keep[f]) && d[f]) patch[f] = d[f];
      });
      if (d.notes && (keep.notes || "").indexOf(d.notes) === -1) patch.notes = ((patch.notes || keep.notes || "") + (patch.notes || keep.notes ? "\n" : "") + d.notes);
    });
    if (Object.keys(patch).length) DB.update("clients", keepId, patch);
    var data = DB.getData();
    var map = {}; dupIds.forEach(function (id) { map[id] = true; });
    data.retards.forEach(function (r) {
      if (!Array.isArray(r.clients)) return;
      var out = [], byId = {};
      r.clients.forEach(function (c) {
        var id = map[c.clientId] ? keepId : c.clientId;
        if (byId[id]) {
          var ex = byId[id];
          var j = (ex.justifications || []).slice();
          (c.justifications || []).forEach(function (k) { if (j.indexOf(k) === -1 && j.length < 3) j.push(k); });
          ex.justifications = j;
          if ((Number(c.tempsRetard) || 0) > (Number(ex.tempsRetard) || 0)) ex.tempsRetard = c.tempsRetard;
          if (!ex.heureDebut && c.heureDebut) ex.heureDebut = c.heureDebut;
          if (!ex.heureFin && c.heureFin) ex.heureFin = c.heureFin;
          if (!ex.temporaliteBadge && c.temporaliteBadge) ex.temporaliteBadge = c.temporaliteBadge;
        } else {
          var copy = { clientId: id, tempsRetard: c.tempsRetard, heureDebut: c.heureDebut || "", heureFin: c.heureFin || "", temporaliteBadge: c.temporaliteBadge || "", justifications: (c.justifications || []).slice() };
          byId[id] = copy; out.push(copy);
        }
      });
      r.clients = out;
    });
    DB.save();
    dupIds.forEach(function (id) { DB.remove("clients", id); });
    DB.logHistorique("Clients", "modification", "Fusion de " + dupIds.length + " doublon(s) dans le client : " + keep.nom);
  }

  function openDoublonsModal(onChange) {
    function body() {
      var groups = findDuplicateGroups(DB.list("clients"));
      if (!groups.length) return '<p class="text-sm" style="margin:0;">Aucun doublon détecté. ✓</p>';
      return '<p class="text-sm text-faint" style="margin-top:0;">Clients au nom, téléphone ou email identiques. Choisissez celui à conserver : les autres seront fusionnés dedans (leurs retards lui seront rattachés).</p>' +
        groups.map(function (g, gi) {
          var best = g.slice().sort(function (a, b) { return retardsCountForClient(b.id) - retardsCountForClient(a.id) || (b.telephone ? 1 : 0) - (a.telephone ? 1 : 0); })[0];
          return '<div class="dup-group" data-dgroup="' + gi + '">' + g.map(function (c) {
            return '<label class="dup-row"><input type="radio" name="keep' + gi + '" value="' + c.id + '"' + (c.id === best.id ? " checked" : "") + ' /> ' +
              '<span><strong>' + LM.escapeHtml(c.nom) + '</strong><span class="text-faint text-sm"> — ' + LM.escapeHtml([c.ville, c.telephone, c.email].filter(Boolean).join(" · ") || "aucune coordonnée") + '</span></span>' +
              '<span class="badge badge-muted">' + retardsCountForClient(c.id) + ' retard(s)</span></label>';
          }).join("") + '<div class="dup-actions"><button type="button" class="btn btn-primary btn-sm" data-dmerge="' + gi + '">Fusionner ces ' + g.length + ' fiches</button></div></div>';
        }).join("");
    }
    LM.openModal({
      title: "Doublons dans l'annuaire",
      wide: true,
      bodyHtml: '<div id="dupBox">' + body() + '</div>',
      footerHtml: '<button class="btn btn-secondary" id="dupClose">Fermer</button>',
      onMount: function (m) {
        function bind() {
          var groups = findDuplicateGroups(DB.list("clients"));
          m.querySelectorAll("[data-dmerge]").forEach(function (btn) {
            btn.addEventListener("click", function () {
              if (!btn.getAttribute("data-confirm")) {
                btn.setAttribute("data-confirm", "1"); btn.textContent = "Confirmer la fusion ?"; btn.classList.remove("btn-primary"); btn.classList.add("btn-danger");
                return;
              }
              var gi = Number(btn.getAttribute("data-dmerge"));
              var checked = m.querySelector('input[name="keep' + gi + '"]:checked');
              var g = groups[gi];
              if (!checked || !g) return;
              var keepId = checked.value;
              mergeClients(keepId, g.filter(function (c) { return c.id !== keepId; }).map(function (c) { return c.id; }));
              LM.toast("Fiches fusionnées.", "success");
              m.querySelector("#dupBox").innerHTML = body(); bind();
              if (onChange) onChange();
            });
          });
        }
        bind();
        m.querySelector("#dupClose").addEventListener("click", LM.closeModal);
      }
    });
  }

  // Pour chaque client, les entrepôts où il a été signalé en retard : { clientId: { cléEntrepôt: nom } }.
  // Le lien se fait par le journal : signalement de retard -> entrée du journal -> entrepôt.
  function computeClientEntrepots() {
    var map = {};
    DB.list("retards").forEach(function (r) {
      var liv = DB.get("livraisons", r.livraisonId);
      if (!liv) return;
      var key = liv.entrepotId || (liv.entrepotNom ? "nom:" + liv.entrepotNom : null);
      if (!key) return;
      var label = (liv.entrepotId && DB.entrepotNom(liv.entrepotId)) || liv.entrepotNom || "Entrepôt inconnu";
      DB.retardClientIds(r).forEach(function (cid) {
        var m = map[cid] || (map[cid] = {});
        m[key] = label;
      });
    });
    return map;
  }

  // Distance (en km) de l'adresse du client : nombre positif ou chaîne vide si non renseignée.
  function distanceLabel(c) {
    var v = c && c.distanceKm;
    if (v === undefined || v === null || v === "" || isNaN(Number(v))) return "";
    return Number(v).toLocaleString("fr-FR", { maximumFractionDigits: 2 }) + " km";
  }

  // Ligne « En retard à : Entrepôt A, Entrepôt B » affichée sous le nom du client (vide si aucun retard).
  function entrepotsLineHtml(ents) {
    var labels = ents ? Object.keys(ents).map(function (k) { return ents[k]; }).sort(function (a, b) { return a.localeCompare(b, "fr"); }) : [];
    if (!labels.length) return "";
    return '<div class="cl-ents"><span class="cl-ents-label">En retard à :</span> ' +
      labels.map(function (l) { return '<span class="cl-ent">' + LM.escapeHtml(l) + '</span>'; }).join("") + '</div>';
  }

  // Adresse postale complète sur une ligne (rue, code postal, ville).
  function adresseLine(c) {
    var cpVille = [c.codePostal, c.ville].filter(Boolean).join(" ");
    return [c.adresse, cpVille].filter(Boolean).join(", ");
  }

  // Lit le champ « Distance (km) » d'un formulaire : null si vide ou invalide (message affiché), "" si vide.
  function readDistance(fd) {
    var raw = (fd.get("distanceKm") || "").toString().trim().replace(",", ".");
    if (raw === "") return { ok: true, value: "" };
    var n = Number(raw);
    if (isNaN(n) || n < 0) return { ok: false };
    return { ok: true, value: Math.round(n * 100) / 100 };
  }

  var DISTANCE_FIELD_HINT = 'Distance en kilomètres associée à l\'adresse du client.';

  function render(content) {
    var risks = computeRisks();
    var nbRisk = Object.keys(risks).filter(function (id) { return risks[id].niveau === "risque" && DB.get("clients", id); }).length;
    var nbDup = findDuplicateGroups(DB.list("clients")).length;
    var clients = DB.list("clients").slice().sort(function (a, b) { return (a.nom || "").localeCompare(b.nom || ""); });
    var clientEnts = computeClientEntrepots();
    // Options du filtre : tous les entrepôts + ceux, hors annuaire, apparus dans le journal.
    var entOptions = DB.list("entrepots").map(function (e) { return { key: e.id, label: e.nom }; });
    Object.keys(clientEnts).forEach(function (cid) {
      Object.keys(clientEnts[cid]).forEach(function (k) {
        if (!entOptions.some(function (o) { return o.key === k; })) entOptions.push({ key: k, label: clientEnts[cid][k] });
      });
    });
    entOptions.sort(function (a, b) { return a.label.localeCompare(b.label, "fr"); });
    entFilter = entFilter.filter(function (k) { return entOptions.some(function (o) { return o.key === k; }); });
    var withRetard = clients.filter(function (c) { return retardsCountForClient(c.id) > 0; });
    var totalSignalements = DB.list("retards").reduce(function (a, r) { return a + DB.retardClientIds(r).length; }, 0);

    var villeCounts = {};
    clients.forEach(function (c) { var v = (c.ville || "").trim() || "Non renseignée"; villeCounts[v] = (villeCounts[v] || 0) + 1; });
    var topVille = Object.keys(villeCounts).sort(function (a, b) { return villeCounts[b] - villeCounts[a]; })[0] || "—";

    content.innerHTML =
      '<div class="grid grid-4" style="margin-bottom:22px;">' +
        kpiC("clients", "Clients enregistrés", DB.fmtNum(clients.length)) +
        kpiC("alert", "Clients avec retard signalé", DB.fmtNum(withRetard.length)) +
        kpiC("retard", "Signalements de retard (total)", DB.fmtNum(totalSignalements)) +
        kpiC("alert", "Clients à risque (90 j)", DB.fmtNum(nbRisk)) +
      '</div>' +
      '<div class="grid grid-2" style="margin-bottom:22px;">' +
        '<div class="card"><h3>Top clients par retards signalés</h3><p class="text-sm">Sur l\'ensemble de l\'historique.</p><div id="chartTopClients" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Répartition par ville</h3><p class="text-sm">Nombre de clients par ville renseignée.</p><div id="chartVilles" style="margin-top:10px;"></div></div>' +
      '</div>' +
      '<div class="card">' +
        '<div class="card-header"><div><h2>Liste des clients</h2><p id="clientCountTxt">' + clients.length + ' client(s) enregistré(s).</p></div>' +
          '<div class="flex gap-8">' +
            '<button class="btn btn-secondary" id="btnDoublons">' + LM.icon("copy") + ' Doublons' + (nbDup ? ' <span class="badge badge-warning">' + nbDup + '</span>' : '') + '</button>' +
            '<button class="btn btn-primary" id="btnNewClient">' + LM.icon("plus") + ' Nouveau client</button>' +
          '</div>' +
        '</div>' +
        '<div class="form-row" style="align-items:flex-end;margin-bottom:0;">' +
          '<div class="field mb-0" style="max-width:320px;"><label>Recherche</label><input type="search" id="clientSearch" placeholder="Nom, adresse, contact, ville…" value="' + LM.escapeHtml(searchQuery) + '" /></div>' +
          '<label class="checkbox-row mb-0" style="margin-bottom:8px;"><input type="checkbox" id="clientRiskOnly"' + (onlyRisk ? " checked" : "") + ' /> <span>Clients à risque / à surveiller uniquement</span></label>' +
        '</div>' +
        '<div class="cl-ent-filter" id="clientEntFilter"></div>' +
        '<div class="table-wrap" style="margin-top:14px;"><table><thead><tr>' +
          '<th>Nom</th><th>Distance</th><th>Téléphone</th><th>Ville</th><th class="num">Retards signalés</th><th></th>' +
        '</tr></thead><tbody id="clientsBody"></tbody></table></div>' +
      '</div>';

    renderCharts(clients);
    renderEntFilter();
    renderRows();

    document.getElementById("btnNewClient").addEventListener("click", function () {
      openClientForm(null, null, function () { render(content); });
    });
    document.getElementById("clientSearch").addEventListener("input", function (e) { searchQuery = e.target.value; renderRows(); });
    document.getElementById("clientRiskOnly").addEventListener("change", function (e) { onlyRisk = e.target.checked; renderRows(); });
    document.getElementById("btnDoublons").addEventListener("click", function () { openDoublonsModal(function () { render(content); }); });

    // Ouverture directe d'une fiche demandée par la recherche globale (Ctrl + K).
    var poClient = App.takePendingOpen("client");
    if (poClient && DB.get("clients", poClient)) openClientDetailModal(DB.get("clients", poClient), function () { render(content); });

    // Filtre par entrepôt(s) : un ou plusieurs entrepôts, un client est affiché s'il a été en retard
    // sur au moins l'un d'eux. Aucun entrepôt coché = pas de filtre.
    function renderEntFilter() {
      var box = document.getElementById("clientEntFilter");
      if (!entOptions.length) { box.innerHTML = ""; return; }
      box.innerHTML =
        '<span class="cl-ent-filter-label">Entrepôts en retard :</span>' +
        entOptions.map(function (o) {
          var on = entFilter.indexOf(o.key) !== -1;
          return '<button type="button" class="cl-chip' + (on ? ' active' : '') + '" aria-pressed="' + (on ? 'true' : 'false') + '" data-entf="' + LM.escapeHtml(o.key) + '">' + LM.escapeHtml(o.label) + '</button>';
        }).join("") +
        (entFilter.length ? '<button type="button" class="btn btn-ghost btn-sm" id="clientEntReset">Tout afficher</button>' : '');
      box.querySelectorAll("[data-entf]").forEach(function (b) {
        b.addEventListener("click", function () {
          var k = b.getAttribute("data-entf");
          var i = entFilter.indexOf(k);
          if (i === -1) entFilter.push(k); else entFilter.splice(i, 1);
          renderEntFilter();
          renderRows();
        });
      });
      var rst = document.getElementById("clientEntReset");
      if (rst) rst.addEventListener("click", function () { entFilter = []; renderEntFilter(); renderRows(); });
    }

    function renderRows() {
      var q = DB.normalizeStr(searchQuery);
      var filtered = clients.filter(function (c) {
        if (onlyRisk && !risks[c.id]) return false;
        if (entFilter.length) {
          var ce = clientEnts[c.id];
          if (!ce || !entFilter.some(function (k) { return !!ce[k]; })) return false;
        }
        if (!q) return true;
        var hay = DB.normalizeStr([c.nom, c.adresse, c.codePostal, c.contact, c.ville, c.email].filter(Boolean).join(" "));
        return hay.indexOf(q) !== -1;
      });
      var countTxt = document.getElementById("clientCountTxt");
      if (countTxt) countTxt.textContent = filtered.length === clients.length ? clients.length + " client(s) enregistré(s)." : filtered.length + " client(s) affiché(s) sur " + clients.length + ".";
      var tbody = document.getElementById("clientsBody");
      if (!filtered.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="6">Aucun client trouvé.</td></tr>'; return; }
      tbody.innerHTML = filtered.map(function (c) {
        var n = retardsCountForClient(c.id);
        return '<tr>' +
          '<td><strong>' + LM.escapeHtml(c.nom) + '</strong>' + (risks[c.id] ? ' <span class="badge ' + (risks[c.id].niveau === "risque" ? "badge-danger" : "badge-warning") + '" title="' + risks[c.id].n + ' retard(s) signalé(s) sur 90 jours">' + (risks[c.id].niveau === "risque" ? "À risque" : "À surveiller") + '</span>' : '') + '' +
          entrepotsLineHtml(clientEnts[c.id]) +
          '<div class="text-sm ' + (adresseLine(c) ? 'text-muted' : 'text-faint') + '">' + (adresseLine(c) ? LM.escapeHtml(adresseLine(c)) : 'Adresse non renseignée') + '</div></td>' +
          '<td class="text-sm" style="white-space:nowrap;">' + (distanceLabel(c) ? LM.escapeHtml(distanceLabel(c)) : '<span class="text-faint">—</span>') + '</td>' +
          '<td class="text-sm">' + (c.telephone ? LM.escapeHtml(c.telephone) : '<span class="text-faint">—</span>') + '</td>' +
          '<td class="text-sm">' + (c.ville ? LM.escapeHtml(c.ville) : '<span class="text-faint">—</span>') + '</td>' +
          '<td class="num">' + (n ? '<span class="badge badge-warning">' + n + '</span>' : '<span class="text-faint">0</span>') + '</td>' +
          '<td class="actions">' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-view="' + c.id + '" title="Voir">' + LM.icon("eye") + '</button>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-del="' + c.id + '" title="Supprimer">' + LM.icon("trash") + '</button>' +
          '</td>' +
        '</tr>';
      }).join("");
      tbody.querySelectorAll("[data-view]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          openClientDetailModal(DB.get("clients", btn.getAttribute("data-view")), function () { render(content); });
        });
      });
      tbody.querySelectorAll("[data-del]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var id = btn.getAttribute("data-del");
          var n = retardsCountForClient(id);
          var msg = n
            ? ("Ce client est mentionné dans " + n + " signalement(s) de retard. Il sera retiré de l'annuaire mais les signalements existants seront conservés (le nom du client n'y sera alors plus affiché). Continuer ?")
            : "Supprimer ce client ?";
          var cDel = DB.get("clients", id);
          LM.confirmDialog(msg, function () {
            DB.remove("clients", id);
            DB.logHistorique("Clients", "suppression", "Suppression client : " + (cDel ? cDel.nom : id));
            LM.toast("Client supprimé.", "success");
            render(content);
          });
        });
      });
    }
  }

  function renderCharts(clients) {
    var counts = clients.map(function (c) { return { label: c.nom, n: retardsCountForClient(c.id) }; })
      .filter(function (c) { return c.n > 0; })
      .sort(function (a, b) { return b.n - a.n; })
      .slice(0, 8);
    LMCharts.barChart(document.getElementById("chartTopClients"), {
      labels: counts.map(function (c) { return c.label; }),
      series: [{ name: "Retards signalés", data: counts.map(function (c) { return c.n; }) }],
      height: 240
    });

    var villeCounts = {};
    clients.forEach(function (c) { var v = (c.ville || "").trim() || "Non renseignée"; villeCounts[v] = (villeCounts[v] || 0) + 1; });
    var villeList = Object.keys(villeCounts).map(function (v) { return { label: v, value: villeCounts[v] }; }).sort(function (a, b) { return b.value - a.value; });
    LMCharts.donutChart(document.getElementById("chartVilles"), { data: villeList, height: 220 });
  }

  // ------------------------------------------------------------------
  // Formulaire d'ajout (pop-up à onglets). presetNom : pré-remplit le nom quand le formulaire est
  // ouvert depuis la création rapide d'un client sur la page Retards.
  // ------------------------------------------------------------------
  function openClientForm(existing, presetNom, onSaved) {
    var isEdit = !!existing;
    var c = existing || { nom: presetNom || "", contact: "", telephone: "", email: "", adresse: "", codePostal: "", ville: "", distanceKm: "", notes: "" };

    LM.openModal({
      title: isEdit ? "Modifier le client" : "Nouveau client",
      wide: true,
      bodyHtml:
        '<div class="tabs">' +
          '<button type="button" class="tab-btn active" data-ctab="coordonnees">Coordonnées</button>' +
          '<button type="button" class="tab-btn" data-ctab="adresse">Adresse &amp; notes</button>' +
        '</div>' +
        '<form id="clientForm">' +
          '<div id="ctabCoordonnees" class="tab-panel active">' +
            '<div class="field"><label>Nom du client *</label><input type="text" name="nom" value="' + LM.escapeHtml(c.nom) + '" required /></div>' +
            '<div class="form-row">' +
              '<div class="field"><label>Contact référent</label><input type="text" name="contact" value="' + LM.escapeHtml(c.contact) + '" /></div>' +
              '<div class="field"><label>Téléphone</label><input type="text" name="telephone" value="' + LM.escapeHtml(c.telephone) + '" /></div>' +
            '</div>' +
            '<div class="field"><label>Email</label><input type="email" name="email" value="' + LM.escapeHtml(c.email) + '" /></div>' +
          '</div>' +
          '<div id="ctabAdresse" class="tab-panel">' +
            '<div class="field"><label>Adresse</label><input type="text" name="adresse" value="' + LM.escapeHtml(c.adresse) + '" /></div>' +
            '<div class="form-row">' +
              '<div class="field"><label>Code postal</label><input type="text" name="codePostal" value="' + LM.escapeHtml(c.codePostal) + '" /></div>' +
              '<div class="field"><label>Ville</label><input type="text" name="ville" value="' + LM.escapeHtml(c.ville) + '" /></div>' +
            '</div>' +
            '<div class="field"><label>Distance (km)</label><input type="text" inputmode="decimal" name="distanceKm" value="' + LM.escapeHtml(c.distanceKm === undefined || c.distanceKm === null ? "" : c.distanceKm) + '" placeholder="Ex : 12,5" style="max-width:200px;" /><div class="hint">' + DISTANCE_FIELD_HINT + '</div></div>' +
            '<div class="field"><label>Notes</label><textarea name="notes">' + LM.escapeHtml(c.notes) + '</textarea></div>' +
          '</div>' +
        '</form>',
      footerHtml:
        '<button class="btn btn-secondary" id="cancelBtn">Annuler</button>' +
        '<button class="btn btn-primary" id="saveBtn">' + (isEdit ? "Enregistrer" : "Créer le client") + '</button>',
      onMount: function (modal) {
        modal.querySelectorAll("[data-ctab]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var key = btn.getAttribute("data-ctab");
            modal.querySelectorAll("[data-ctab]").forEach(function (b) { b.classList.toggle("active", b === btn); });
            modal.querySelectorAll(".tab-panel").forEach(function (p) { p.classList.remove("active"); });
            modal.querySelector(key === "coordonnees" ? "#ctabCoordonnees" : "#ctabAdresse").classList.add("active");
          });
        });
        modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
        modal.querySelector("#saveBtn").addEventListener("click", function () {
          var fd = new FormData(modal.querySelector("#clientForm"));
          var nom = (fd.get("nom") || "").toString().trim();
          if (!nom) { LM.toast("Le nom du client est obligatoire.", "danger"); return; }
          var dist = readDistance(fd);
          if (!dist.ok) { LM.toast("La distance doit être un nombre positif (en km).", "danger"); return; }
          var payload = {
            nom: nom,
            contact: (fd.get("contact") || "").toString().trim(),
            telephone: (fd.get("telephone") || "").toString().trim(),
            email: (fd.get("email") || "").toString().trim(),
            adresse: (fd.get("adresse") || "").toString().trim(),
            codePostal: (fd.get("codePostal") || "").toString().trim(),
            ville: (fd.get("ville") || "").toString().trim(),
            distanceKm: dist.value,
            notes: (fd.get("notes") || "").toString().trim()
          };
          var saved = isEdit ? DB.update("clients", c.id, payload) : DB.add("clients", payload);
          if (isEdit) {
            var changes = DB.summarizeFieldChanges(c, payload, { contact: "Contact", telephone: "Téléphone", email: "Email", adresse: "Adresse", codePostal: "Code postal", ville: "Ville", distanceKm: "Distance (km)" });
            DB.logHistorique("Clients", "modification", "Modification client : " + nom + (changes ? " -> " + changes : ""));
          } else {
            DB.logHistorique("Clients", "ajout", "Ajout client : " + nom);
          }
          LM.toast(isEdit ? "Client mis à jour." : "Client créé.", "success");
          LM.closeModal();
          if (typeof onSaved === "function") onSaved(saved);
        });
      }
    });
  }

  // ------------------------------------------------------------------
  // Fiche client (bouton "Voir") : pop-up à onglets Informations (édition) / Récapitulatif.
  // ------------------------------------------------------------------
  function openClientDetailModal(client, onChange) {
    if (!client) return;

    LM.openModal({
      title: LM.escapeHtml(client.nom),
      wide: true,
      bodyHtml:
        '<div class="tabs">' +
          '<button type="button" class="tab-btn active" data-cdtab="info">Informations</button>' +
          '<button type="button" class="tab-btn" data-cdtab="recap">Récapitulatif</button>' +
        '</div>' +
        '<div id="cdPanelInfo" class="tab-panel active"></div>' +
        '<div id="cdPanelRecap" class="tab-panel"></div>',
      footerHtml: '<button class="btn btn-secondary" id="closeBtn">Fermer</button>',
      onMount: function (modal) {
        modal.querySelector("#closeBtn").addEventListener("click", LM.closeModal);
        modal.querySelectorAll("[data-cdtab]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            modal.querySelectorAll("[data-cdtab]").forEach(function (b) { b.classList.toggle("active", b === btn); });
            modal.querySelectorAll(".tab-panel").forEach(function (p) { p.classList.remove("active"); });
            var key = btn.getAttribute("data-cdtab");
            modal.querySelector(key === "info" ? "#cdPanelInfo" : "#cdPanelRecap").classList.add("active");
          });
        });
        renderInfo();
        renderRecap();

        function renderInfo() {
          var panel = modal.querySelector("#cdPanelInfo");
          panel.innerHTML =
            '<form id="clientInfoForm" style="margin-top:14px;">' +
              '<div class="field"><label>Nom du client *</label><input type="text" name="nom" value="' + LM.escapeHtml(client.nom) + '" required /></div>' +
              '<div class="form-row">' +
                '<div class="field"><label>Contact référent</label><input type="text" name="contact" value="' + LM.escapeHtml(client.contact || "") + '" /></div>' +
                '<div class="field"><label>Téléphone</label><input type="text" name="telephone" value="' + LM.escapeHtml(client.telephone || "") + '" /></div>' +
              '</div>' +
              '<div class="field"><label>Email</label><input type="email" name="email" value="' + LM.escapeHtml(client.email || "") + '" /></div>' +
              '<div class="field"><label>Adresse</label><input type="text" name="adresse" value="' + LM.escapeHtml(client.adresse || "") + '" /></div>' +
              '<div class="form-row">' +
                '<div class="field"><label>Code postal</label><input type="text" name="codePostal" value="' + LM.escapeHtml(client.codePostal || "") + '" /></div>' +
                '<div class="field"><label>Ville</label><input type="text" name="ville" value="' + LM.escapeHtml(client.ville || "") + '" /></div>' +
              '</div>' +
              '<div class="field"><label>Distance (km)</label><input type="text" inputmode="decimal" name="distanceKm" value="' + LM.escapeHtml(client.distanceKm === undefined || client.distanceKm === null ? "" : client.distanceKm) + '" placeholder="Ex : 12,5" style="max-width:200px;" /><div class="hint">' + DISTANCE_FIELD_HINT + '</div></div>' +
              '<div class="field"><label>Notes</label><textarea name="notes">' + LM.escapeHtml(client.notes || "") + '</textarea></div>' +
              '<button type="submit" class="btn btn-primary">' + LM.icon("check") + ' Enregistrer les modifications</button>' +
            '</form>';
          panel.querySelector("#clientInfoForm").addEventListener("submit", function (e) {
            e.preventDefault();
            var fd = new FormData(e.target);
            var nom = (fd.get("nom") || "").toString().trim();
            if (!nom) { LM.toast("Le nom du client est obligatoire.", "danger"); return; }
            var dist = readDistance(fd);
            if (!dist.ok) { LM.toast("La distance doit être un nombre positif (en km).", "danger"); return; }
            var beforeClient = client;
            var payload = {
              nom: nom,
              contact: (fd.get("contact") || "").toString().trim(),
              telephone: (fd.get("telephone") || "").toString().trim(),
              email: (fd.get("email") || "").toString().trim(),
              adresse: (fd.get("adresse") || "").toString().trim(),
              codePostal: (fd.get("codePostal") || "").toString().trim(),
              ville: (fd.get("ville") || "").toString().trim(),
              distanceKm: dist.value,
              notes: (fd.get("notes") || "").toString().trim()
            };
            client = DB.update("clients", client.id, payload);
            var changes = DB.summarizeFieldChanges(beforeClient, payload, { contact: "Contact", telephone: "Téléphone", email: "Email", adresse: "Adresse", codePostal: "Code postal", ville: "Ville", distanceKm: "Distance (km)" });
            DB.logHistorique("Clients", "modification", "Modification client : " + nom + (changes ? " -> " + changes : ""));
            LM.toast("Client mis à jour.", "success");
            if (typeof onChange === "function") onChange();
          });
        }

        function renderRecap() {
          var panel = modal.querySelector("#cdPanelRecap");
          var retards = DB.list("retards").filter(function (r) { return DB.retardClientIds(r).indexOf(client.id) !== -1; })
            .slice().sort(function (a, b) { return (b.createdAt || "").localeCompare(a.createdAt || ""); });

          // Détail propre à ce client (temps de retard + justificatifs) pour chaque signalement.
          var clientEntries = retards.map(function (r) {
            var ce = (r.clients || []).filter(function (c) { return c.clientId === client.id; })[0];
            return { retard: r, tempsRetard: ce ? ce.tempsRetard : null, heureDebut: ce ? (ce.heureDebut || "") : "", heureFin: ce ? (ce.heureFin || "") : "", temporaliteBadge: ce ? (ce.temporaliteBadge || "") : "", justifications: ce && Array.isArray(ce.justifications) ? ce.justifications : [] };
          });
          var tempsList = clientEntries.map(function (e) { return Number(e.tempsRetard); }).filter(function (t) { return isFinite(t) && t > 0; });
          var tempsMoyen = tempsList.length ? Math.round(tempsList.reduce(function (a, b) { return a + b; }, 0) / tempsList.length) : null;

          panel.innerHTML =
            '<div class="grid grid-2" style="margin:14px 0;">' +
              kpiC("retard", "Signalements de retard", DB.fmtNum(retards.length)) +
              kpiC("calendar", "Dernier signalement", retards.length ? (livDate(retards[0]) ? DB.fmtDate(livDate(retards[0])) : "—") : "—") +
            '</div>' +
            (tempsMoyen != null ?
              '<div class="grid grid-2" style="margin:0 0 14px;">' + kpiC("clock", "Temps de retard moyen", tempsMoyen + " min") + '</div>' : "") +
            (clientEntries.length ?
              '<div class="table-wrap"><table><thead><tr><th>Date</th><th>Entrepôt</th><th class="num">Temps de retard</th><th>Créneau de commande</th><th>Badge</th><th>Justificatifs</th><th>Commentaire</th></tr></thead><tbody>' +
                clientEntries.map(function (e) {
                  var r = e.retard;
                  var liv = DB.get("livraisons", r.livraisonId);
                  var justifsLabels = e.justifications.map(function (key) { return DB.listeLabel("motifsRetard", key) || "Justificatif supprimé"; });
                  return '<tr>' +
                    '<td class="text-sm">' + (liv ? DB.fmtDate(liv.date) : '<span class="text-faint">Entrée supprimée</span>') + '</td>' +
                    '<td class="text-sm">' + (liv ? LM.escapeHtml(liv.entrepotNom || DB.entrepotNom(liv.entrepotId) || "—") : "—") + '</td>' +
                    '<td class="num">' + (e.tempsRetard != null ? DB.fmtNum(e.tempsRetard) + " min" : '<span class="text-faint">—</span>') + '</td>' +
                    '<td class="text-sm" style="white-space:nowrap;">' + ((e.heureDebut || e.heureFin) ? LM.escapeHtml((e.heureDebut || "?") + " – " + (e.heureFin || "?")) : '<span class="text-faint">—</span>') + '</td>' +
                    '<td class="text-sm">' + (e.temporaliteBadge ? LM.escapeHtml(DB.listeLabel("temporalitesBadge", e.temporaliteBadge) || "Valeur supprimée") : '<span class="text-faint">—</span>') + '</td>' +
                    '<td class="text-sm">' + (justifsLabels.length ? LM.escapeHtml(justifsLabels.join(", ")) : '<span class="text-faint">—</span>') + '</td>' +
                    '<td class="text-sm">' + (r.commentaire ? LM.escapeHtml(r.commentaire) : '<span class="text-faint">—</span>') + '</td>' +
                  '</tr>';
                }).join("") +
              '</tbody></table></div>'
              : '<p class="text-faint text-sm" style="margin-top:14px;">Aucun retard signalé pour ce client.</p>');

          function livDate(r) { var liv = DB.get("livraisons", r.livraisonId); return liv ? liv.date : null; }
        }
      }
    });
  }

  function kpiC(iconName, label, value) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }
})();

/* ==== js/retards.js ==== */
/*! retards.js - Suivi des retards de livraison : même principe que la page Analyse (période,
    KPIs, graphiques), mais appliqué aux entrées du journal des livraisons (import Excel et
    saisie manuelle, page Analyse) pour y signaler le nombre de livraisons en retard et les
    clients concernés. */
(function () {
  "use strict";

  var period = { preset: "30j", start: null, end: null };
  var journalPage = 1;
  var PAGE_SIZE = 20;
  var onlyRetard = false;
  // Filtres locaux au journal (indépendants de la "Période d'analyse" ci-dessus) : permettent de
  // retrouver rapidement une ou plusieurs entrées par date, entrepôt et/ou livreur.
  var journalDateMode = "toutes"; // "toutes" (période ci-dessus) | "unique" | "periode"
  var journalDateSingle = DB.todayISO();
  var journalDateStart = null;
  var journalDateEnd = null;
  var journalEntIds = null; // null = tous ; sinon tableau d'ids (ou UNASSIGNED)
  var journalLivIds = null;
  var UNASSIGNED = "__non_attribue__";

  applyPreset("30j");
  App.registerPage("retards", { title: "Retards", subtitle: "Suivi des retards de livraison et des clients concernés", render: render });

  // ------------------------------------------------------------------
  // Période (même principe que la page Analyse)
  // ------------------------------------------------------------------
  function applyPreset(preset) {
    var end = new Date();
    var start = new Date();
    if (preset === "7j") { start.setDate(end.getDate() - 6); }
    else if (preset === "30j") { start.setDate(end.getDate() - 29); }
    else if (preset === "90j") { start.setDate(end.getDate() - 89); }
    else if (preset === "mois_courant") { start = new Date(end.getFullYear(), end.getMonth(), 1); }
    else if (preset === "mois_dernier") {
      start = new Date(end.getFullYear(), end.getMonth() - 1, 1);
      end = new Date(end.getFullYear(), end.getMonth(), 0);
    }
    period.preset = preset;
    period.start = start.toISOString().slice(0, 10);
    period.end = end.toISOString().slice(0, 10);
  }

  function livraisonsInRange(start, end) {
    return DB.list("livraisons").filter(function (r) { return r.date >= start && r.date <= end; });
  }

  function retardsInRange(start, end) {
    return DB.list("retards").filter(function (r) {
      var liv = DB.get("livraisons", r.livraisonId);
      return liv && liv.date >= start && liv.date <= end;
    });
  }

  function entrepotLabel(r) { return r.entrepotId ? (DB.entrepotNom(r.entrepotId) || r.entrepotNom || "Entrepôt inconnu") : (r.entrepotNom || "Non renseigné"); }
  function entrepotKey(r) { return r.entrepotId || ("n:" + DB.normalizeStr(r.entrepotNom || "")); }
  function livreurLabel(r) { return r.livreurId ? (DB.livreurNom(r.livreurId) || r.livreurNom || "Livreur inconnu") : (r.livreurNom || "Non renseigné"); }

  // ------------------------------------------------------------------
  // Rendu principal
  // ------------------------------------------------------------------
  function render(content) {
    content.innerHTML =
      '<div class="card">' +
        '<div class="card-header"><div><h2>Période d\'analyse</h2><p>Choisissez une période pour filtrer les statistiques de retard ci-dessous.</p></div>' +
          '<button class="btn btn-pdf" id="btnExportRetardsPdf">' + LM.icon("file") + ' Exporter en PDF</button>' +
        '</div>' +
        '<div class="flex gap-8" style="flex-wrap:wrap;margin-bottom:14px;" id="presetRow"></div>' +
        '<div class="form-row" id="customRow" style="' + (period.preset === "custom" ? "" : "display:none;") + '">' +
          '<div class="field"><label>Du</label><input type="date" id="customStart" value="' + period.start + '" /></div>' +
          '<div class="field"><label>Au</label><input type="date" id="customEnd" value="' + period.end + '" /></div>' +
          '<div class="field" style="align-self:flex-end;"><button class="btn btn-secondary" id="applyCustom">Appliquer</button></div>' +
        '</div>' +
      '</div>' +
      '<div class="grid grid-4" id="kpiRow" style="margin-bottom:14px;"></div>' +
      '<div class="grid grid-2" id="kpiRow2" style="margin-bottom:22px;"></div>' +
      '<div class="grid grid-2">' +
        '<div class="card"><h3>Livraisons en retard par jour</h3><p class="text-sm">Évolution sur la période sélectionnée.</p><div id="chartLine" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Retards par entrepôt</h3><p class="text-sm">Comparaison entre sites.</p><div id="chartBarEnt" style="margin-top:10px;"></div></div>' +
      '</div>' +
      '<div class="grid grid-2">' +
        '<div class="card"><h3>Top clients touchés</h3><p class="text-sm">Nombre de signalements par client sur la période.</p><div id="chartTopClients" style="margin-top:10px;"></div></div>' +
        '<div class="card"><h3>Entrées avec vs sans retard</h3><p class="text-sm">Part des entrées du journal concernées par un retard.</p><div id="chartDonut" style="margin-top:10px;"></div></div>' +
      '</div>' +
      '<div class="card"><h3>Retards par justificatif</h3><p class="text-sm">Nombre de fois où chaque justificatif a été sélectionné, sur la période (liste personnalisable depuis Annexes).</p><div id="chartMotifs" style="margin-top:10px;"></div></div>' +
      '<div class="card" id="retBadgeCard"></div>' +
      '<div class="card" id="retDistCard"></div>' +
      '<div class="card" id="recidiveCard"></div>' +
      '<div class="card" id="clientsConcernesCard"></div>' +
      '<div class="card">' +
        '<div id="journalFilterCard"></div>' +
        '<div class="table-wrap"><table><thead><tr>' +
          '<th>Date</th><th>Entrepôt</th><th>Livreur</th><th class="num">Livraisons</th><th>Retard signalé</th><th>Clients concernés</th><th></th>' +
        '</tr></thead><tbody id="journalBody"></tbody></table></div>' +
        '<div class="flex gap-10" style="margin-top:14px;align-items:center;justify-content:flex-end;">' +
          '<button class="btn btn-secondary btn-sm" id="prevPage">Précédent</button>' +
          '<span class="text-sm" id="pageLabel"></span>' +
          '<button class="btn btn-secondary btn-sm" id="nextPage">Suivant</button>' +
        '</div>' +
      '</div>';

    renderPresetRow();
    renderKpis();
    renderCharts();
    renderBadgeCard();
    renderDistRetard();
    renderRecidivistes();
    renderClientsConcernes();
    renderJournalFilterCard();
    renderJournal();

    document.getElementById("btnExportRetardsPdf").addEventListener("click", openExportRetardsPdfModal);
  }

  // ------------------------------------------------------------------
  // Cadre de filtres du journal : case "uniquement les entrées signalées" + tri/filtre par
  // date, entrepôt et livreur. Redessiné à chaque changement pour afficher/masquer les champs
  // de date conditionnels et tenir à jour le bouton "Réinitialiser les filtres".
  // ------------------------------------------------------------------
  function renderJournalFilterCard() {
    var container = document.getElementById("journalFilterCard");
    var entrepots = DB.list("entrepots");
    var livreurs = DB.list("livreurs").slice().sort(function (a, b) { return DB.livreurNomComplet(a).localeCompare(DB.livreurNomComplet(b), "fr"); });
    var hasUnassignedEnt = DB.list("livraisons").some(function (r) { return !r.entrepotId; });
    var hasUnassignedLiv = DB.list("livraisons").some(function (r) { return !r.livreurId; });
    var filtersActive = journalDateMode !== "toutes" || journalEntIds !== null || journalLivIds !== null;

    container.innerHTML =
      '<div class="flex-between" style="margin-bottom:4px;">' +
        '<h2 style="margin:0;">Journal des livraisons</h2>' +
        (filtersActive ? '<button type="button" class="text-link" id="journalFilterResetBtn">Réinitialiser les filtres</button>' : "") +
      '</div>' +
      '<p class="text-sm" style="margin-top:2px;">Entrées reprises de la page Analyse (import Excel et saisie manuelle) : signalez-y le nombre de livraisons en retard et les clients concernés.</p>' +
      '<div class="checkbox-row" style="margin-bottom:14px;">' +
        '<input type="checkbox" id="onlyRetardCb"' + (onlyRetard ? " checked" : "") + ' />' +
        '<label for="onlyRetardCb" style="margin:0;">Afficher uniquement les entrées avec un retard signalé</label>' +
      '</div>' +
      '<div class="form-row" style="align-items:flex-end;">' +
        '<div class="field mb-0"><label>Trier / filtrer par date</label><select id="journalDateModeSelect">' +
          '<option value="toutes"' + (journalDateMode === "toutes" ? " selected" : "") + '>Période d\'analyse sélectionnée ci-dessus</option>' +
          '<option value="unique"' + (journalDateMode === "unique" ? " selected" : "") + '>Une date précise</option>' +
          '<option value="periode"' + (journalDateMode === "periode" ? " selected" : "") + '>Une période personnalisée</option>' +
        '</select></div>' +
        (journalDateMode === "unique" ?
          '<div class="field mb-0"><label>Date</label><input type="date" id="journalDateSingleInput" value="' + (journalDateSingle || "") + '" /></div>'
          : "") +
        (journalDateMode === "periode" ?
          '<div class="field mb-0"><label>Du</label><input type="date" id="journalDateStartInput" value="' + (journalDateStart || "") + '" /></div>' +
          '<div class="field mb-0"><label>Au</label><input type="date" id="journalDateEndInput" value="' + (journalDateEnd || "") + '" /></div>'
          : "") +
        (journalDateMode !== "toutes" ? '<div class="field mb-0"><button type="button" class="btn btn-secondary btn-sm" id="journalDateApplyBtn">Appliquer</button></div>' : "") +
      '</div>' +
      '<div class="form-row">' +
        '<div class="field mb-0"><label>Entrepôt(s)</label><select id="journalEntFilter" multiple size="4">' +
          entrepots.map(function (e) {
            var sel = journalEntIds === null || journalEntIds.indexOf(e.id) !== -1;
            return '<option value="' + e.id + '"' + (sel ? " selected" : "") + '>' + LM.escapeHtml(e.nom) + '</option>';
          }).join("") +
          (hasUnassignedEnt ? '<option value="' + UNASSIGNED + '"' + ((journalEntIds === null || journalEntIds.indexOf(UNASSIGNED) !== -1) ? " selected" : "") + '>Non reconnu / non renseigné</option>' : "") +
        '</select><div class="hint">Tous sélectionnés par défaut. Ctrl/Cmd + clic pour affiner.</div></div>' +
        '<div class="field mb-0"><label>Livreur(s)</label><select id="journalLivFilter" multiple size="4">' +
          livreurs.map(function (l) {
            var sel = journalLivIds === null || journalLivIds.indexOf(l.id) !== -1;
            return '<option value="' + l.id + '"' + (sel ? " selected" : "") + '>' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</option>';
          }).join("") +
          (hasUnassignedLiv ? '<option value="' + UNASSIGNED + '"' + ((journalLivIds === null || journalLivIds.indexOf(UNASSIGNED) !== -1) ? " selected" : "") + '>Non renseigné</option>' : "") +
        '</select><div class="hint">Tous sélectionnés par défaut. Ctrl/Cmd + clic pour affiner.</div></div>' +
      '</div>';

    document.getElementById("onlyRetardCb").addEventListener("change", function (e) {
      onlyRetard = e.target.checked;
      journalPage = 1;
      renderJournalFilterCard();
      renderJournal();
    });

    document.getElementById("journalDateModeSelect").addEventListener("change", function (e) {
      journalDateMode = e.target.value;
      journalPage = 1;
      renderJournalFilterCard();
      renderJournal();
    });

    var journalDateApplyBtn = document.getElementById("journalDateApplyBtn");
    if (journalDateApplyBtn) {
      journalDateApplyBtn.addEventListener("click", function () {
        if (journalDateMode === "unique") {
          var v = document.getElementById("journalDateSingleInput").value;
          if (!v) { LM.toast("Merci de choisir une date.", "danger"); return; }
          journalDateSingle = v;
        } else if (journalDateMode === "periode") {
          var s = document.getElementById("journalDateStartInput").value;
          var e2 = document.getElementById("journalDateEndInput").value;
          if (!s || !e2 || s > e2) { LM.toast("Plage de dates invalide.", "danger"); return; }
          journalDateStart = s; journalDateEnd = e2;
        }
        journalPage = 1;
        renderJournal();
      });
    }

    document.getElementById("journalEntFilter").addEventListener("change", function (e) {
      var opts = Array.prototype.slice.call(e.target.selectedOptions).map(function (o) { return o.value; });
      journalEntIds = (opts.length === e.target.options.length) ? null : opts;
      journalPage = 1;
      renderJournalFilterCard();
      renderJournal();
    });

    document.getElementById("journalLivFilter").addEventListener("change", function (e) {
      var opts = Array.prototype.slice.call(e.target.selectedOptions).map(function (o) { return o.value; });
      journalLivIds = (opts.length === e.target.options.length) ? null : opts;
      journalPage = 1;
      renderJournalFilterCard();
      renderJournal();
    });

    var journalFilterResetBtn = document.getElementById("journalFilterResetBtn");
    if (journalFilterResetBtn) {
      journalFilterResetBtn.addEventListener("click", function () {
        journalDateMode = "toutes"; journalDateSingle = DB.todayISO(); journalDateStart = null; journalDateEnd = null;
        journalEntIds = null; journalLivIds = null; onlyRetard = false;
        journalPage = 1;
        renderJournalFilterCard();
        renderJournal();
      });
    }
  }

  // Applique les filtres locaux du journal (date / entrepôt / livreur / uniquement signalées).
  function journalFilteredRows() {
    var base;
    if (journalDateMode === "unique" && journalDateSingle) {
      base = livraisonsInRange(journalDateSingle, journalDateSingle);
    } else if (journalDateMode === "periode" && journalDateStart && journalDateEnd) {
      base = livraisonsInRange(journalDateStart, journalDateEnd);
    } else {
      base = livraisonsInRange(period.start, period.end);
    }
    if (onlyRetard) {
      base = base.filter(function (r) { var ret = DB.retardPourLivraison(r.id); return ret && (Number(ret.nbLivraisonsRetard) || 0) > 0; });
    }
    if (journalEntIds) {
      var entSet = {}; journalEntIds.forEach(function (id) { entSet[id] = true; });
      base = base.filter(function (r) { return !!entSet[r.entrepotId || UNASSIGNED]; });
    }
    if (journalLivIds) {
      var livSet = {}; journalLivIds.forEach(function (id) { livSet[id] = true; });
      base = base.filter(function (r) { return !!livSet[r.livreurId || UNASSIGNED]; });
    }
    return base;
  }

  // Statut d'étude du retard pour une entrée du journal, utilisé pour la pastille à côté du
  // bouton "Gérer les retards" :
  //  - rouge : non étudié du tout (aucun signalement enregistré) ;
  //  - orange : signalement incomplet — soit le nombre de clients renseignés ne correspond pas
  //    au nombre de retards déclarés (ex : 6 retards signalés mais seulement 4 clients ajoutés),
  //    soit au moins un client en retard n'a aucun justificatif (minimum 1 par client) ;
  //  - vert : entièrement documenté (autant de clients que de retards, chacun avec au moins un
  //    justificatif), ou explicitement marqué "Aucun retard".
  function retardDotStatus(r, ret) {
    if (!ret) return { cls: "warn", title: "Retards non étudiés pour cette entrée." };
    if (ret.aucunRetard) return { cls: "ok", title: "Étudié : aucun retard sur cette entrée." };
    var clients = Array.isArray(ret.clients) ? ret.clients : [];
    var nbClients = clients.length;
    var nbRetard = Number(ret.nbLivraisonsRetard) || 0;
    if (nbClients !== nbRetard) {
      return { cls: "missing", title: "À compléter : " + nbRetard + " retard(s) déclaré(s) pour seulement " + nbClients + " client(s) renseigné(s)." };
    }
    var sansJustif = clients.filter(function (c) { return !Array.isArray(c.justifications) || c.justifications.length === 0; }).length;
    if (sansJustif > 0) {
      return { cls: "missing", title: "Justificatif manquant pour " + sansJustif + " client(s) sur " + nbClients + "." };
    }
    return { cls: "ok", title: "Étudié : " + nbRetard + " retard(s) documenté(s) (" + nbClients + " client(s)), tous justifiés." };
  }

  function renderPresetRow() {
    var presets = [
      { key: "7j", label: "7 derniers jours" },
      { key: "30j", label: "30 derniers jours" },
      { key: "90j", label: "90 derniers jours" },
      { key: "mois_courant", label: "Mois en cours" },
      { key: "mois_dernier", label: "Mois dernier" },
      { key: "custom", label: "Période personnalisée" }
    ];
    var row = document.getElementById("presetRow");
    row.innerHTML = presets.map(function (p) {
      return '<button class="btn btn-sm ' + (period.preset === p.key ? "btn-primary" : "btn-secondary") + '" data-preset="' + p.key + '">' + p.label + '</button>';
    }).join("");
    row.querySelectorAll("[data-preset]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var key = btn.getAttribute("data-preset");
        if (key === "custom") {
          period.preset = "custom";
          document.getElementById("customRow").style.display = "";
          renderPresetRow();
          return;
        }
        applyPreset(key);
        renderPresetRow();
        renderKpis();
        renderCharts();
        renderBadgeCard(); renderDistRetard(); renderRecidivistes(); renderClientsConcernes();
        journalPage = 1;
        renderJournal();
      });
    });
    var applyCustomBtn = document.getElementById("applyCustom");
    if (applyCustomBtn) {
      applyCustomBtn.addEventListener("click", function () {
        var s = document.getElementById("customStart").value;
        var e = document.getElementById("customEnd").value;
        if (!s || !e || s > e) { LM.toast("Plage de dates invalide.", "danger"); return; }
        period.preset = "custom"; period.start = s; period.end = e;
        renderKpis();
        renderCharts();
        renderBadgeCard(); renderDistRetard(); renderRecidivistes(); renderClientsConcernes();
        journalPage = 1;
        renderJournal();
      });
    }
  }

  // ------------------------------------------------------------------
  // KPIs
  // ------------------------------------------------------------------
  function renderKpis() {
    var livRows = livraisonsInRange(period.start, period.end);
    var retRows = retardsInRange(period.start, period.end);

    var totalLivraisons = livRows.reduce(function (a, r) { return a + (Number(r.nbLivraisons) || 0); }, 0);
    var totalRetard = retRows.reduce(function (a, r) { return a + (Number(r.nbLivraisonsRetard) || 0); }, 0);
    var tauxRetard = totalLivraisons ? Math.round((totalRetard / totalLivraisons) * 1000) / 10 : 0;
    var entreesAvecRetard = retRows.filter(function (r) { return (Number(r.nbLivraisonsRetard) || 0) > 0; }).length;
    var clientsSet = {};
    retRows.forEach(function (r) { DB.retardClientIds(r).forEach(function (id) { clientsSet[id] = true; }); });

    document.getElementById("kpiRow").innerHTML =
      kpiR("retard", "Livraisons en retard", DB.fmtNum(totalRetard)) +
      kpiR("trend", "Taux de retard", tauxRetard + " %") +
      kpiR("alert", "Entrées avec retard signalé", DB.fmtNum(entreesAvecRetard)) +
      kpiR("clients", "Clients touchés", DB.fmtNum(Object.keys(clientsSet).length));

    // Temps de retard moyen et justificatif le plus fréquent : calculés client par client
    // (chacun porte désormais son propre temps de retard et jusqu'à 3 justificatifs).
    var tempsList = [];
    var motifsCount = {};
    retRows.forEach(function (r) {
      (r.clients || []).forEach(function (c) {
        var t = Number(c.tempsRetard);
        if (isFinite(t) && t > 0) tempsList.push(t);
        (c.justifications || []).forEach(function (key) { motifsCount[key] = (motifsCount[key] || 0) + 1; });
      });
    });
    var tempsMoyen = tempsList.length ? Math.round(tempsList.reduce(function (a, b) { return a + b; }, 0) / tempsList.length) : 0;
    var motifTop = Object.keys(motifsCount).sort(function (a, b) { return motifsCount[b] - motifsCount[a]; })[0];
    var motifTopLabel = motifTop ? ((DB.listeLabel("motifsRetard", motifTop) || "Justificatif supprimé") + " (" + motifsCount[motifTop] + ")") : "—";

    document.getElementById("kpiRow2").innerHTML =
      kpiR("clock", "Temps de retard moyen", tempsList.length ? (tempsMoyen + " min") : "—") +
      kpiR("tag", "Justificatif le plus fréquent", motifTopLabel);
  }

  // ------------------------------------------------------------------
  // Graphiques
  // ------------------------------------------------------------------
  function renderCharts() {
    var livRows = livraisonsInRange(period.start, period.end);
    var retRows = retardsInRange(period.start, period.end);
    var livById = {};
    livRows.forEach(function (r) { livById[r.id] = r; });

    // Ligne : retards par jour
    var byDay = {};
    retRows.forEach(function (r) {
      var liv = DB.get("livraisons", r.livraisonId);
      if (!liv) return;
      byDay[liv.date] = (byDay[liv.date] || 0) + (Number(r.nbLivraisonsRetard) || 0);
    });
    var days = [];
    var d0 = new Date(period.start), d1 = new Date(period.end);
    for (var d = new Date(d0); d <= d1; d.setDate(d.getDate() + 1)) days.push(d.toISOString().slice(0, 10));
    LMCharts.lineChart(document.getElementById("chartLine"), {
      labels: days.map(function (iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); }),
      series: [{ name: "Livraisons en retard", data: days.map(function (iso) { return byDay[iso] || 0; }) }],
      height: 260
    });

    // Barres : retards par entrepôt
    var byEnt = {};
    retRows.forEach(function (r) {
      var liv = DB.get("livraisons", r.livraisonId);
      if (!liv) return;
      var k = entrepotKey(liv);
      if (!byEnt[k]) byEnt[k] = { label: entrepotLabel(liv), n: 0 };
      byEnt[k].n += Number(r.nbLivraisonsRetard) || 0;
    });
    var entList = Object.keys(byEnt).map(function (k) { return byEnt[k]; }).sort(function (a, b) { return b.n - a.n; });
    LMCharts.barChart(document.getElementById("chartBarEnt"), {
      labels: entList.map(function (e) { return e.label; }),
      series: [{ name: "Livraisons en retard", data: entList.map(function (e) { return e.n; }) }],
      height: 260
    });

    // Top clients touchés
    var byClient = {};
    retRows.forEach(function (r) {
      DB.retardClientIds(r).forEach(function (id) {
        if (!byClient[id]) byClient[id] = { label: DB.clientNom(id) || "Client supprimé", n: 0 };
        byClient[id].n++;
      });
    });
    var clientList = Object.keys(byClient).map(function (k) { return byClient[k]; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 8);
    LMCharts.barChart(document.getElementById("chartTopClients"), {
      labels: clientList.map(function (c) { return c.label; }),
      series: [{ name: "Signalements", data: clientList.map(function (c) { return c.n; }) }],
      height: 260
    });

    // Donut : entrées avec vs sans retard
    var withRetard = retRows.filter(function (r) { return (Number(r.nbLivraisonsRetard) || 0) > 0; }).length;
    var withoutRetard = Math.max(0, livRows.length - withRetard);
    LMCharts.donutChart(document.getElementById("chartDonut"), {
      data: [
        { label: "Sans retard signalé", value: withoutRetard },
        { label: "Avec retard signalé", value: withRetard }
      ],
      height: 240
    });

    // Barres : retards par justificatif (liste personnalisable depuis Annexes)
    var byMotif = {};
    retRows.forEach(function (r) {
      (r.clients || []).forEach(function (c) {
        (c.justifications || []).forEach(function (key) {
          if (!byMotif[key]) byMotif[key] = { label: DB.listeLabel("motifsRetard", key) || "Justificatif supprimé", n: 0 };
          byMotif[key].n++;
        });
      });
    });
    var motifList = Object.keys(byMotif).map(function (k) { return byMotif[k]; }).sort(function (a, b) { return b.n - a.n; });
    LMCharts.barChart(document.getElementById("chartMotifs"), {
      labels: motifList.map(function (m) { return m.label; }),
      series: [{ name: "Sélections", data: motifList.map(function (m) { return m.n; }) }],
      height: 260
    });
  }

  // ------------------------------------------------------------------
  // Livreurs récidivistes : au moins RECIDIVE_SEUIL retards signalés sur la période. Croisé avec
  // le planning : on compte les retards survenus un jour où le livreur dépassait le nombre de
  // jours consécutifs autorisé ou n'avait pas le repos minimum (réglages du Planning).
  // ------------------------------------------------------------------
  var RECIDIVE_SEUIL = 3;

  // ------------------------------------------------------------------
  // Retards et distances. Partagée par la page et l'export PDF.
  //  - Côté journal : on rapproche les km parcourus (journal des livraisons, qui incluent déjà les
  //    trajets vers les clients en retard) du taux de retard de la même entrée.
  //  - Côté clients : distance (fiche client) des clients signalés en retard.
  // ------------------------------------------------------------------
  function pearson(xs, ys) {
    var n = xs.length;
    if (n < 3) return null;
    var mx = 0, my = 0, i;
    for (i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
    mx /= n; my /= n;
    var sxy = 0, sxx = 0, syy = 0;
    for (i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) * (xs[i] - mx); syy += (ys[i] - my) * (ys[i] - my); }
    if (!sxx || !syy) return null;
    return sxy / Math.sqrt(sxx * syy);
  }
  function corrText(r, n, what) {
    if (r == null || n < 10) return "Pas assez d'entrées (au moins 10 nécessaires) pour mesurer un lien fiable.";
    var a = Math.abs(r), force = a < 0.2 ? "aucun lien net" : a < 0.4 ? "un lien faible" : a < 0.6 ? "un lien modéré" : "un lien marqué";
    if (a < 0.2) return "Aucun lien net entre " + what + " (corrélation " + (Math.round(r * 100) / 100).toLocaleString("fr-FR") + " sur " + n + " entrées).";
    return "On observe " + force + " entre " + what + " : " + (r > 0 ? "plus la valeur augmente, plus le taux de retard a tendance à monter" : "plus la valeur augmente, plus le taux de retard a tendance à baisser") + " (corrélation " + (Math.round(r * 100) / 100).toLocaleString("fr-FR") + " sur " + n + " entrées).";
  }
  function avgOf(a) { return a.length ? a.reduce(function (s, x) { return s + x; }, 0) / a.length : null; }
  function f1(n) { return (Math.round(n * 10) / 10).toLocaleString("fr-FR"); }

  function distRetardAnalysis(livRows) {
    var entries = [];
    livRows.forEach(function (r) {
      var km = Number(r.km) || 0, nb = Number(r.nbLivraisons) || 0;
      if (km <= 0 || nb <= 0) return;
      var ret = DB.retardPourLivraison(r.id);
      var signaled = !!(ret && !ret.aucunRetard);
      var nr = signaled ? (Number(ret.nbLivraisonsRetard) || 0) : 0;
      var ts = [];
      if (signaled) (ret.clients || []).forEach(function (c) { var t = Number(c.tempsRetard); if (c.tempsRetard != null && c.tempsRetard !== "" && isFinite(t) && t > 0) ts.push(t); });
      entries.push({ r: r, km: km, nb: nb, ret: nr, taux: nr / nb * 100, kmLiv: km / nb, temps: ts });
    });
    var D = { entries: entries, n: entries.length };
    var withR = entries.filter(function (e) { return e.ret > 0; }), withoutR = entries.filter(function (e) { return e.ret === 0; });
    D.nWith = withR.length; D.nWithout = withoutR.length;
    D.kmWith = avgOf(withR.map(function (e) { return e.km; }));
    D.kmWithout = avgOf(withoutR.map(function (e) { return e.km; }));
    D.kmLivWith = avgOf(withR.map(function (e) { return e.kmLiv; }));
    D.kmLivWithout = avgOf(withoutR.map(function (e) { return e.kmLiv; }));
    D.totalKm = entries.reduce(function (s, e) { return s + e.km; }, 0);
    D.totalLiv = entries.reduce(function (s, e) { return s + e.nb; }, 0);
    D.totalRet = entries.reduce(function (s, e) { return s + e.ret; }, 0);
    D.taux = D.totalLiv ? D.totalRet / D.totalLiv * 100 : 0;
    D.rKm = pearson(entries.map(function (e) { return e.km; }), entries.map(function (e) { return e.taux; }));
    D.rKmLiv = pearson(entries.map(function (e) { return e.kmLiv; }), entries.map(function (e) { return e.taux; }));

    // Tranches de km parcourus (par entrée du journal)
    var bins = LM.kmBins(entries.map(function (e) { return e.km; }));
    D.bins = bins.labels.map(function (l) { return { label: l, n: 0, liv: 0, ret: 0, temps: [], km: 0 }; });
    if (entries.length) entries.forEach(function (e) {
      var b = D.bins[bins.index(e.km)];
      b.n++; b.liv += e.nb; b.ret += e.ret; b.km += e.km; e.temps.forEach(function (t) { b.temps.push(t); });
    });
    D.bins.forEach(function (b) { b.taux = b.liv ? b.ret / b.liv * 100 : 0; b.tempsAvg = b.temps.length ? Math.round(avgOf(b.temps)) : null; });
    var binsOk = D.bins.filter(function (b) { return b.liv > 0; });
    D.binTop = binsOk.slice().sort(function (a, b) { return b.taux - a.taux; })[0] || null;
    D.binLow = binsOk.slice().sort(function (a, b) { return a.taux - b.taux; })[0] || null;

    // Par entrepôt et par livreur
    function group(keyFn, labelFn) {
      var map = {};
      entries.forEach(function (e) {
        var k = keyFn(e.r);
        var g = map[k] = map[k] || { label: labelFn(e.r), n: 0, km: 0, liv: 0, ret: 0 };
        g.n++; g.km += e.km; g.liv += e.nb; g.ret += e.ret;
      });
      return Object.keys(map).map(function (k) {
        var g = map[k];
        g.kmEntry = g.km / g.n; g.kmLiv = g.liv ? g.km / g.liv : 0; g.taux = g.liv ? g.ret / g.liv * 100 : 0;
        return g;
      }).sort(function (a, b) { return b.kmLiv - a.kmLiv; });
    }
    D.ents = group(entrepotKey, entrepotLabel);
    D.livs = group(function (r) { return r.livreurId || ("n:" + DB.normalizeStr(r.livreurNom || "")); }, livreurLabel);

    // Constats en clair
    var C = [];
    if (D.kmWith != null && D.kmWithout != null) {
      var diff = D.kmWithout ? Math.round((D.kmWith - D.kmWithout) / D.kmWithout * 100) : 0;
      C.push("Les entrées avec retard totalisent en moyenne " + f1(D.kmWith) + " km, contre " + f1(D.kmWithout) + " km pour celles sans retard (" + (diff > 0 ? "+" : "") + diff + " %).");
    }
    if (D.binTop && D.binLow && D.binTop !== D.binLow) C.push("Tranche de km la plus touchée : " + D.binTop.label + " (" + f1(D.binTop.taux) + " % de retard) ; la moins touchée : " + D.binLow.label + " (" + f1(D.binLow.taux) + " %).");
    C.push(corrText(D.rKm, D.n, "les km parcourus et le taux de retard"));
    D.constats = C;

    // Distances des clients en retard (fiche client)
    var details = LM.retardAnalysis(livRows).details;
    var cl = details.map(function (x) {
      var c = DB.get("clients", x.clientId);
      var km = c && c.distanceKm !== "" && c.distanceKm != null ? Number(c.distanceKm) : NaN;
      return { clientId: x.clientId, nom: c ? c.nom : "Client supprimé", ville: c ? (c.ville || "") : "", km: isFinite(km) ? km : null, temps: x.temps, date: x.row.date };
    });
    var known = cl.filter(function (x) { return x.km != null; });
    D.cl = { n: cl.length, nKnown: known.length, avg: avgOf(known.map(function (x) { return x.km; })), max: null, bins: [], top: [], avgAll: null, r: null };
    D.cl.max = known.slice().sort(function (a, b) { return b.km - a.km; })[0] || null;
    var allKm = DB.list("clients").map(function (c) { return (c.distanceKm !== "" && c.distanceKm != null) ? Number(c.distanceKm) : NaN; }).filter(function (v) { return isFinite(v); });
    D.cl.avgAll = avgOf(allKm);
    var cb = [["< 5 km", 0, 5], ["5–10 km", 5, 10], ["10–20 km", 10, 20], ["≥ 20 km", 20, Infinity]];
    D.cl.bins = cb.map(function (b) {
      var g = known.filter(function (x) { return x.km >= b[1] && x.km < b[2]; });
      var ts = g.filter(function (x) { return x.temps != null; }).map(function (x) { return x.temps; });
      return { label: b[0], n: g.length, tempsAvg: ts.length ? Math.round(avgOf(ts)) : null };
    });
    var withT = known.filter(function (x) { return x.temps != null; });
    D.cl.r = withT.length >= 8 ? pearson(withT.map(function (x) { return x.km; }), withT.map(function (x) { return x.temps; })) : null;
    D.cl.nT = withT.length;
    var per = {};
    known.forEach(function (x) { var g = per[x.clientId] = per[x.clientId] || { nom: x.nom, ville: x.ville, km: x.km, n: 0, ts: [] }; g.n++; if (x.temps != null) g.ts.push(x.temps); });
    D.cl.top = Object.keys(per).map(function (k) { var g = per[k]; g.tempsAvg = g.ts.length ? Math.round(avgOf(g.ts)) : null; return g; }).sort(function (a, b) { return (b.km - a.km) || (b.n - a.n); }).slice(0, 6);
    D.cl.unknown = cl.length - known.length;
    return D;
  }

  function distRetardKpis(D, kp) {
    return kp("zones", "Km moyens — entrées avec retard", D.kmWith != null ? f1(D.kmWith) + " km" : "—") +
      kp("zones", "Km moyens — entrées sans retard", D.kmWithout != null ? f1(D.kmWithout) + " km" : "—") +
      kp("trend", "Lien km ↔ taux de retard", (D.rKm != null && D.n >= 10) ? ("r = " + (Math.round(D.rKm * 100) / 100).toLocaleString("fr-FR")) : "—") +
      kp("clients", "Distance moyenne des clients en retard", D.cl.avg != null ? f1(D.cl.avg) + " km" : "—");
  }

  function renderDistRetard() {
    var host = document.getElementById("retDistCard");
    if (!host) return;
    var D = distRetardAnalysis(livraisonsInRange(period.start, period.end));
    var head = '<div class="card-header"><div><h2>Retards et distances</h2><p>Km du journal comparés aux retards signalés, puis distance des clients en retard (fiche client).</p></div></div>';
    if (!D.n && !D.cl.n) {
      host.innerHTML = head + '<p class="text-sm text-faint" style="margin:0;">Aucune entrée avec des km renseignés ni client en retard sur cette période.</p>';
      return;
    }
    function kp(ic, label, v) { return kpiR(ic, label, v); }
    var html = head;
    if (D.n) {
      html += '<div class="grid grid-4" style="margin-bottom:14px;">' + distRetardKpis(D, kp) + '</div>' +
        '<ul class="text-sm" style="margin:0 0 14px;padding-left:18px;line-height:1.7;">' + D.constats.map(function (c) { return '<li>' + LM.escapeHtml(c) + '</li>'; }).join("") + '</ul>' +
        '<div class="grid grid-2">' +
          '<div class="card"><h3>Taux de retard par tranche de km</h3><p class="text-sm">Retards ÷ livraisons des entrées du journal, regroupées selon leurs km.</p><div id="chartRdBins" style="margin-top:10px;"></div></div>' +
          '<div class="card"><h3>Retard moyen par tranche de km</h3><p class="text-sm">Temps de retard moyen (minutes) des clients saisis.</p><div id="chartRdTemps" style="margin-top:10px;"></div></div>' +
        '</div>' +
        '<div class="grid grid-2">' +
          '<div class="card"><h3>Entrepôts : km et retards</h3><p class="text-sm">Triés par km par livraison.</p><div class="table-wrap"><table><thead><tr><th>Entrepôt</th><th class="num">Km / entrée</th><th class="num">Km / livraison</th><th class="num">Taux de retard</th></tr></thead><tbody>' +
            (D.ents.map(function (g) { return '<tr><td>' + LM.escapeHtml(g.label) + '</td><td class="num">' + f1(g.kmEntry) + '</td><td class="num">' + f1(g.kmLiv) + '</td><td class="num">' + f1(g.taux) + ' %</td></tr>'; }).join("")) + '</tbody></table></div></div>' +
          '<div class="card"><h3>Livreurs : km et retards</h3><p class="text-sm">Triés par km par livraison.</p><div class="table-wrap"><table><thead><tr><th>Livreur</th><th class="num">Km / entrée</th><th class="num">Km / livraison</th><th class="num">Taux de retard</th></tr></thead><tbody>' +
            (D.livs.slice(0, 12).map(function (g) { return '<tr><td>' + LM.escapeHtml(g.label) + '</td><td class="num">' + f1(g.kmEntry) + '</td><td class="num">' + f1(g.kmLiv) + '</td><td class="num">' + f1(g.taux) + ' %</td></tr>'; }).join("")) + '</tbody></table></div></div>' +
        '</div>';
    } else {
      html += '<p class="text-sm text-faint">Aucune entrée avec des km renseignés sur cette période : l\'analyse « km du journal » n\'est pas disponible.</p>';
    }
    html += '<h3 style="margin:8px 0 4px;">Distance des clients en retard</h3>';
    if (!D.cl.nKnown) {
      html += '<p class="text-sm text-faint" style="margin:0;">Aucun client en retard avec une distance renseignée sur cette période.</p>';
    } else {
      html += '<p class="text-sm" style="margin:0 0 10px;">' + D.cl.nKnown + ' retard(s) avec distance connue sur ' + D.cl.n + (D.cl.avgAll != null ? ' · distance moyenne de l\'ensemble des clients : ' + f1(D.cl.avgAll) + ' km' : '') +
        (D.cl.max ? ' · plus éloigné : ' + LM.escapeHtml(D.cl.max.nom) + ' (' + f1(D.cl.max.km) + ' km, ' + DB.fmtDate(D.cl.max.date) + ')' : '') + '.</p>' +
        '<p class="text-sm" style="margin:0 0 10px;">' + LM.escapeHtml(D.cl.r == null ? "Pas assez de retards chiffrés (au moins 8) pour mesurer le lien entre la distance du client et le temps de retard." : (Math.abs(D.cl.r) < 0.2 ? "Aucun lien net entre la distance du client et le temps de retard" : (D.cl.r > 0 ? "Plus le client est loin, plus le retard est long" : "Plus le client est loin, plus le retard est court")) + " (corrélation " + (Math.round(D.cl.r * 100) / 100).toLocaleString("fr-FR") + " sur " + D.cl.nT + " retards).") + '</p>' +
        '<div class="grid grid-2">' +
          '<div class="card"><h3>Temps de retard moyen par distance client</h3><p class="text-sm">Minutes, selon la distance de la fiche client.</p><div id="chartRdCl" style="margin-top:10px;"></div></div>' +
          '<div class="card"><h3>Clients en retard les plus éloignés</h3><p class="text-sm">Distance, nombre de retards et retard moyen.</p><div class="table-wrap"><table><thead><tr><th>Client</th><th class="num">Distance</th><th class="num">Retards</th><th class="num">Retard moyen</th></tr></thead><tbody>' +
            D.cl.top.map(function (g) { return '<tr><td>' + LM.escapeHtml(g.nom) + (g.ville ? ' <span class="text-faint">· ' + LM.escapeHtml(g.ville) + '</span>' : '') + '</td><td class="num">' + f1(g.km) + ' km</td><td class="num">' + g.n + '</td><td class="num">' + (g.tempsAvg != null ? g.tempsAvg + ' min' : '—') + '</td></tr>'; }).join("") + '</tbody></table></div></div>' +
        '</div>';
    }
    host.innerHTML = html;
    if (D.n) {
      LMCharts.barChart(document.getElementById("chartRdBins"), { labels: D.bins.map(function (b) { return b.label; }), series: [{ name: "Taux de retard", data: D.bins.map(function (b) { return Math.round(b.taux * 10) / 10; }) }], yFormat: function (v) { return (Math.round(v * 100) / 100).toLocaleString("fr-FR") + " %"; }, height: 240 });
      LMCharts.barChart(document.getElementById("chartRdTemps"), { labels: D.bins.map(function (b) { return b.label; }), series: [{ name: "Retard moyen (min)", data: D.bins.map(function (b) { return b.tempsAvg || 0; }) }], height: 240 });
    }
    if (D.cl.nKnown) LMCharts.barChart(document.getElementById("chartRdCl"), { labels: D.cl.bins.map(function (b) { return b.label; }), series: [{ name: "Retard moyen (min)", data: D.cl.bins.map(function (b) { return b.tempsAvg || 0; }) }], height: 240 });
  }

  // Temporalité pour badger : répartition des clients en retard et retard moyen par valeur.
  function renderBadgeCard() {
    var host = document.getElementById("retBadgeCard");
    if (!host) return;
    var rows = livraisonsInRange(period.start, period.end);
    var A = LM.retardAnalysis(rows);
    var head = '<div class="card-header"><div><h2>Temporalité pour badger</h2><p>Le livreur a-t-il badgé avant, pendant ou après le créneau de commande ? (saisie dans « Gérer les retards », liste modifiable dans Annexes)</p></div></div>';
    if (!A.details.length) { host.innerHTML = head + '<p class="text-sm text-faint" style="margin:0;">Aucun client en retard sur cette période.</p>'; return; }
    if (!A.badgeKnown) { host.innerHTML = head + '<p class="text-sm text-faint" style="margin:0;">Aucune temporalité renseignée sur cette période (' + A.details.length + ' client(s) en retard).</p>'; return; }
    host.innerHTML = head + '<div class="grid grid-2"><div><div id="chartRetBadgeP"></div></div><div>' + LM.badgeListHtml(A.badge, A.details.length) + '</div></div>';
    LMCharts.barChart(document.getElementById("chartRetBadgeP"), { labels: A.badge.map(function (b) { return b.label; }), series: [{ name: "Clients en retard", data: A.badge.map(function (b) { return b.n; }) }], height: 220 });
  }

  function renderRecidivistes() {
    var host = document.getElementById("recidiveCard");
    if (!host) return;
    var retRows = retardsInRange(period.start, period.end);
    var livRows = livraisonsInRange(period.start, period.end);
    var alertes = DB.planningAlertes(period.start, period.end);
    var fatigue = {};
    alertes.consecutifs.concat(alertes.reposInsuffisant).forEach(function (a) { fatigue[a.livreurId + "|" + a.date] = true; });

    var totalLiv = {};
    livRows.forEach(function (r) { if (r.livreurId) totalLiv[r.livreurId] = (totalLiv[r.livreurId] || 0) + (Number(r.nbLivraisons) || 0); });

    var byLiv = {};
    retRows.forEach(function (r) {
      var liv = DB.get("livraisons", r.livraisonId);
      if (!liv || !liv.livreurId) return;
      var g = byLiv[liv.livreurId] = byLiv[liv.livreurId] || { id: liv.livreurId, n: 0, fatigue: 0, last: "", motifs: {} };
      g.n++;
      if (fatigue[liv.livreurId + "|" + liv.date]) g.fatigue++;
      if (liv.date > g.last) g.last = liv.date;
      (r.clients || []).forEach(function (c) { (c.justifications || []).forEach(function (k) { g.motifs[k] = (g.motifs[k] || 0) + 1; }); });
    });
    var list = Object.keys(byLiv).map(function (k) { return byLiv[k]; })
      .filter(function (g) { return g.n >= RECIDIVE_SEUIL; })
      .sort(function (a, b) { return b.n - a.n; });

    var body;
    if (!list.length) {
      body = '<p class="text-sm text-faint" style="margin:0;">Aucun livreur n\'a atteint ' + RECIDIVE_SEUIL + ' retards signalés sur la période. ✓</p>';
    } else {
      body = '<div class="table-wrap"><table><thead><tr><th>Livreur</th><th class="num">Retards</th><th class="num">Taux</th><th>Cause la plus fréquente</th><th>Jours de fatigue</th><th>Dernier retard</th><th></th></tr></thead><tbody>' +
        list.map(function (g) {
          var top = Object.keys(g.motifs).sort(function (a, b) { return g.motifs[b] - g.motifs[a]; })[0];
          var taux = totalLiv[g.id] ? (g.n / totalLiv[g.id]) * 100 : 0;
          return '<tr><td><strong>' + LM.escapeHtml(DB.livreurNom(g.id) || "Livreur supprimé") + '</strong></td>' +
            '<td class="num">' + g.n + '</td>' +
            '<td class="num">' + taux.toFixed(1).replace(".", ",") + ' %</td>' +
            '<td class="text-sm">' + (top ? LM.escapeHtml(DB.listeLabel("motifsRetard", top) || "—") : '<span class="text-faint">—</span>') + '</td>' +
            '<td class="text-sm">' + (g.fatigue ? '<span class="badge badge-warning" title="Retards survenus un jour de série trop longue ou de repos trop court">' + g.fatigue + ' sur ' + g.n + '</span>' : '<span class="text-faint">0</span>') + '</td>' +
            '<td class="text-sm">' + DB.fmtDate(g.last) + '</td>' +
            '<td class="actions"><button class="btn btn-ghost btn-sm" data-recplan="' + g.last + '">Voir le planning</button></td></tr>';
        }).join("") + '</tbody></table></div>';
    }
    host.innerHTML = '<div class="card-header"><div><h3 style="margin:0;">Livreurs récidivistes</h3><p class="text-sm" style="margin:2px 0 0;">Livreurs avec ' + RECIDIVE_SEUIL + ' retards signalés ou plus sur la période, croisés avec leur planning (jours consécutifs, repos).</p></div></div>' + body;
    host.querySelectorAll("[data-recplan]").forEach(function (b) {
      b.addEventListener("click", function () { App.pendingPlanningFocus = b.getAttribute("data-recplan"); location.hash = "#/planning"; });
    });
  }

  // ------------------------------------------------------------------
  // Clients concernés par un retard sur la période + export CSV / PDF
  // ------------------------------------------------------------------
  function clientsConcernesRows() {
    var byC = {};
    retardsInRange(period.start, period.end).forEach(function (r) {
      var liv = DB.get("livraisons", r.livraisonId);
      (r.clients || []).forEach(function (c) {
        var g = byC[c.clientId] = byC[c.clientId] || { id: c.clientId, n: 0, minutes: 0, nbT: 0, last: "", motifs: {} };
        g.n++;
        var t = Number(c.tempsRetard);
        if (isFinite(t) && t > 0) { g.minutes += t; g.nbT++; }
        if (liv && liv.date > g.last) g.last = liv.date;
        (c.justifications || []).forEach(function (k) { g.motifs[k] = (g.motifs[k] || 0) + 1; });
      });
    });
    return Object.keys(byC).map(function (k) {
      var g = byC[k], cl = DB.get("clients", g.id) || {};
      var top = Object.keys(g.motifs).sort(function (a, b) { return g.motifs[b] - g.motifs[a]; })[0];
      return {
        nom: cl.nom || "Client supprimé", contact: cl.contact || "", telephone: cl.telephone || "", email: cl.email || "",
        adresse: cl.adresse || "", ville: cl.ville || "", n: g.n,
        tempsMoyen: g.nbT ? Math.round(g.minutes / g.nbT) : null, last: g.last,
        cause: top ? (DB.listeLabel("motifsRetard", top) || "") : ""
      };
    }).sort(function (a, b) { return b.n - a.n || a.nom.localeCompare(b.nom, "fr"); });
  }

  function renderClientsConcernes() {
    var host = document.getElementById("clientsConcernesCard");
    if (!host) return;
    var rows = clientsConcernesRows();
    host.innerHTML =
      '<div class="card-header"><div><h3 style="margin:0;">Clients concernés par un retard</h3><p class="text-sm" style="margin:2px 0 0;">' + rows.length + ' client(s) sur la période, du plus au moins touché.</p></div>' +
        '<div class="flex gap-8"><button class="btn btn-secondary" id="btnCliCsv"' + (rows.length ? '' : ' disabled') + '>' + LM.icon("download") + ' Exporter en CSV</button>' +
        '<button class="btn btn-pdf" id="btnCliPdf"' + (rows.length ? '' : ' disabled') + '>' + LM.icon("file") + ' Exporter en PDF</button></div></div>' +
      (rows.length ? '<div class="table-wrap"><table><thead><tr><th>Client</th><th>Ville</th><th class="num">Signalements</th><th class="num">Retard moyen</th><th>Cause principale</th><th>Dernier retard</th></tr></thead><tbody>' +
        rows.slice(0, 10).map(function (r) {
          return '<tr><td><strong>' + LM.escapeHtml(r.nom) + '</strong></td><td class="text-sm">' + LM.escapeHtml(r.ville || "—") + '</td><td class="num">' + r.n + '</td>' +
            '<td class="num">' + (r.tempsMoyen !== null ? r.tempsMoyen + " min" : "—") + '</td><td class="text-sm">' + LM.escapeHtml(r.cause || "—") + '</td><td class="text-sm">' + DB.fmtDate(r.last) + '</td></tr>';
        }).join("") + '</tbody></table></div>' + (rows.length > 10 ? '<p class="text-sm text-faint" style="margin-top:8px;">10 premiers clients affichés — l\'export contient la liste complète.</p>' : '') :
        '<p class="text-sm text-faint" style="margin:0;">Aucun client concerné par un retard sur cette période.</p>');

    var csvBtn = document.getElementById("btnCliCsv"), pdfBtn = document.getElementById("btnCliPdf");
    if (csvBtn) csvBtn.addEventListener("click", function () {
      function q(v) { v = (v === null || v === undefined) ? "" : String(v); return '"' + v.replace(/"/g, '""') + '"'; }
      var lines = [["Client", "Contact", "Téléphone", "Email", "Adresse", "Ville", "Signalements", "Retard moyen (min)", "Dernier retard", "Cause principale"].map(q).join(";")];
      rows.forEach(function (r) {
        lines.push([r.nom, r.contact, r.telephone, r.email, r.adresse, r.ville, r.n, r.tempsMoyen === null ? "" : r.tempsMoyen, r.last ? DB.fmtDate(r.last) : "", r.cause].map(q).join(";"));
      });
      var blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "clients_concernes_retards_" + period.start + "_" + period.end + ".csv";
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      LM.toast("Export CSV téléchargé.", "success");
    });
    if (pdfBtn) pdfBtn.addEventListener("click", function () {
      var body = '<table class="pr-table"><thead><tr><th>Client</th><th>Contact</th><th>Téléphone</th><th>Ville</th><th>Signalements</th><th>Retard moyen</th><th>Cause principale</th><th>Dernier retard</th></tr></thead><tbody>' +
        rows.map(function (r) {
          return '<tr><td><strong>' + LM.escapeHtml(r.nom) + '</strong></td><td>' + LM.escapeHtml(r.contact || "—") + '</td><td>' + LM.escapeHtml(r.telephone || "—") + '</td><td>' + LM.escapeHtml(r.ville || "—") + '</td><td>' + r.n + '</td><td>' + (r.tempsMoyen !== null ? r.tempsMoyen + " min" : "—") + '</td><td>' + LM.escapeHtml(r.cause || "—") + '</td><td>' + (r.last ? DB.fmtDate(r.last) : "—") + '</td></tr>';
        }).join("") + '</tbody></table>';
      LM.printReport("Clients concernés par un retard", body, { subtitle: "Période du " + DB.fmtDate(period.start) + " au " + DB.fmtDate(period.end) + " — " + rows.length + " client(s)" });
    });
  }

  // ------------------------------------------------------------------
  // Journal (entrées reprises de la page Analyse)
  // ------------------------------------------------------------------
  function renderJournal() {
    var all = journalFilteredRows().sort(function (a, b) { return b.date.localeCompare(a.date); });
    var totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
    if (journalPage > totalPages) journalPage = totalPages;
    var pageRows = all.slice((journalPage - 1) * PAGE_SIZE, journalPage * PAGE_SIZE);

    document.getElementById("pageLabel").textContent = "Page " + journalPage + " / " + totalPages + " (" + all.length + " entrée(s))";
    document.getElementById("prevPage").disabled = journalPage <= 1;
    document.getElementById("nextPage").disabled = journalPage >= totalPages;

    var tbody = document.getElementById("journalBody");
    if (!pageRows.length) {
      tbody.innerHTML = '<tr class="empty-row"><td colspan="7">Aucune entrée sur cette période.</td></tr>';
    } else {
      tbody.innerHTML = pageRows.map(function (r) {
        var ret = DB.retardPourLivraison(r.id);
        var n = ret ? (Number(ret.nbLivraisonsRetard) || 0) : 0;
        var clientsNoms = ret ? DB.retardClientIds(ret).map(function (id) { return DB.clientNom(id) || "Client supprimé"; }) : [];
        var dot = retardDotStatus(r, ret);
        var statutHtml = ret && ret.aucunRetard ?
          '<span class="badge badge-success">Aucun retard</span>' :
          (n > 0 ? '<span class="badge badge-warning">' + n + ' en retard</span>' : '<span class="text-faint">Aucun</span>');
        return '<tr>' +
          '<td>' + DB.fmtDate(r.date) + '</td>' +
          '<td>' + LM.escapeHtml(entrepotLabel(r)) + '</td>' +
          '<td>' + LM.escapeHtml(livreurLabel(r)) + '</td>' +
          '<td class="num">' + DB.fmtNum(r.nbLivraisons) + '</td>' +
          '<td>' + statutHtml + '</td>' +
          '<td class="text-sm">' + (clientsNoms.length ? LM.escapeHtml(clientsNoms.join(", ")) : '<span class="text-faint">—</span>') + '</td>' +
          '<td class="actions">' +
            '<span class="retard-dot retard-dot-' + dot.cls + '" title="' + LM.escapeHtml(dot.title) + '"></span>' +
            '<button class="btn btn-ghost btn-sm btn-icon" data-manage="' + r.id + '" title="Gérer les retards">' + LM.icon("retard") + '</button>' +
          '</td>' +
        '</tr>';
      }).join("");
      tbody.querySelectorAll("[data-manage]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var row = DB.get("livraisons", btn.getAttribute("data-manage"));
          if (row) openRetardForm(row, function () { renderKpis(); renderCharts(); renderJournal(); });
        });
      });
    }

    var prevBtn = document.getElementById("prevPage"), nextBtn = document.getElementById("nextPage");
    prevBtn.onclick = function () { journalPage--; renderJournal(); };
    nextBtn.onclick = function () { journalPage++; renderJournal(); };
  }

  // ------------------------------------------------------------------
  // Export PDF : statistiques de retard + détail des signalements sur la période choisie,
  // filtrables par entrepôt et livreur, avec sections activables.
  // ------------------------------------------------------------------
  function openExportRetardsPdfModal() {
    var entrepots = DB.list("entrepots");
    var livreurs = DB.list("livreurs").slice().sort(function (a, b) { return DB.livreurNomComplet(a).localeCompare(DB.livreurNomComplet(b), "fr"); });
    var hasUnassignedEnt = DB.list("livraisons").some(function (r) { return !r.entrepotId; });
    var hasUnassignedLiv = DB.list("livraisons").some(function (r) { return !r.livreurId; });

    LM.openModal({
      title: "Exporter les retards en PDF",
      wide: true,
      bodyHtml:
        '<p class="text-sm text-faint" style="margin-top:0;">Générez un rapport PDF des retards signalés, filtré par période, entrepôt et livreur.</p>' +
        '<div class="form-row">' +
          '<div class="field"><label>Du</label><input type="date" id="retPdfStart" value="' + period.start + '" /></div>' +
          '<div class="field"><label>Au</label><input type="date" id="retPdfEnd" value="' + period.end + '" /></div>' +
        '</div>' +
        '<div class="form-row">' +
          '<div class="field"><label>Entrepôts à inclure</label><select id="retPdfEnt" multiple size="6">' +
            entrepots.map(function (e) { return '<option value="' + e.id + '" selected>' + LM.escapeHtml(e.nom) + '</option>'; }).join("") +
            (hasUnassignedEnt ? '<option value="' + UNASSIGNED + '" selected>Non reconnu / non renseigné</option>' : "") +
          '</select><div class="hint">Tous sélectionnés par défaut. Ctrl/Cmd + clic pour affiner.</div></div>' +
          '<div class="field"><label>Livreurs à inclure</label><select id="retPdfLiv" multiple size="6">' +
            livreurs.map(function (l) { return '<option value="' + l.id + '" selected>' + LM.escapeHtml(DB.livreurNomComplet(l)) + '</option>'; }).join("") +
            (hasUnassignedLiv ? '<option value="' + UNASSIGNED + '" selected>Non renseigné</option>' : "") +
          '</select><div class="hint">Tous sélectionnés par défaut. Ctrl/Cmd + clic pour affiner.</div></div>' +
        '</div>' +
        '<div class="field">' +
          '<label class="checkbox-row" style="margin-bottom:8px;"><input type="checkbox" id="retPdfOnly"' + (onlyRetard ? " checked" : "") + ' /> N\'inclure dans le détail que les entrées avec un retard signalé</label>' +
        '</div>' +
        '<div class="field">' +
          '<label>Sections à inclure</label>' +
          [
            { key: "kpis", label: "Indicateurs clés (KPI, évolution vs période précédente)" },
            { key: "evolution", label: "Évolution par jour et entrées avec / sans retard" },
            { key: "entrepots", label: "Retards par entrepôt" },
            { key: "clients", label: "Clients touchés" },
            { key: "motifs", label: "Retards par justificatif" },
            { key: "analyse", label: "Temps de retard, distance et jours de la semaine" },
            { key: "badge", label: "Temporalité pour badger" },
            { key: "distances", label: "Retards et distances (km du journal, distance des clients)" },
            { key: "recidivistes", label: "Livreurs récidivistes" },
            { key: "detail", label: "Détail des signalements (clients, créneaux, justificatifs)" }
          ].map(function (s) {
            return '<label class="checkbox-row" style="margin-bottom:8px;"><input type="checkbox" data-retpdfsection="' + s.key + '" checked /> ' + s.label + '</label>';
          }).join("") +
        '</div>',
      footerHtml:
        '<button class="btn btn-secondary" id="cancelBtn">Annuler</button>' +
        '<button class="btn btn-pdf" id="retPdfGo">' + LM.icon("file") + ' Générer le PDF</button>',
      onMount: function (modal) {
        modal.querySelector("#cancelBtn").addEventListener("click", LM.closeModal);
        modal.querySelector("#retPdfGo").addEventListener("click", function () {
          var start = modal.querySelector("#retPdfStart").value;
          var end = modal.querySelector("#retPdfEnd").value;
          if (!start || !end || start > end) { LM.toast("Période invalide.", "danger"); return; }

          var entSelect = modal.querySelector("#retPdfEnt");
          var entOpts = Array.prototype.slice.call(entSelect.selectedOptions);
          if (!entOpts.length) { LM.toast("Sélectionnez au moins un entrepôt.", "danger"); return; }
          var entSet = {}; entOpts.forEach(function (o) { entSet[o.value] = true; });
          var entTotal = entSelect.options.length;

          var livSelect = modal.querySelector("#retPdfLiv");
          var livOpts = Array.prototype.slice.call(livSelect.selectedOptions);
          if (!livOpts.length) { LM.toast("Sélectionnez au moins un livreur.", "danger"); return; }
          var livSet = {}; livOpts.forEach(function (o) { livSet[o.value] = true; });
          var livTotal = livSelect.options.length;

          var sections = {};
          Array.prototype.slice.call(modal.querySelectorAll("[data-retpdfsection]")).forEach(function (cb) {
            sections[cb.getAttribute("data-retpdfsection")] = cb.checked;
          });
          if (!Object.keys(sections).some(function (k) { return sections[k]; })) { LM.toast("Sélectionnez au moins une section à inclure.", "danger"); return; }

          var onlySignaled = modal.querySelector("#retPdfOnly").checked;

          LM.closeModal();
          exportRetardsPdf({
            start: start, end: end,
            entSet: entSet, entAll: entTotal === entOpts.length,
            livSet: livSet, livAll: livTotal === livOpts.length,
            onlySignaled: onlySignaled,
            sections: sections
          });
        });
      }
    });
  }

  function exportRetardsPdf(f) {
    function matchesFilters(liv) {
      var entKey = liv.entrepotId || UNASSIGNED;
      var livKey = liv.livreurId || UNASSIGNED;
      return !!f.entSet[entKey] && !!f.livSet[livKey];
    }

    var livRows = livraisonsInRange(f.start, f.end).filter(matchesFilters);
    var retRows = retardsInRange(f.start, f.end).filter(function (r) {
      var liv = DB.get("livraisons", r.livraisonId);
      return liv && matchesFilters(liv);
    });
    var COL = LM.PR_COL;

    var periodeLabel = "Période : " + DB.fmtDate(f.start) + " → " + DB.fmtDate(f.end);
    var entLabel = "Entrepôts : " + (f.entAll ? "tous" : "sélection personnalisée");
    var livLabel = "Livreurs : " + (f.livAll ? "tous" : "sélection personnalisée");
    var subtitle = LM.escapeHtml(periodeLabel + "\n" + entLabel + " — " + livLabel);
    function pct1(n) { return (Math.round(n * 10) / 10).toLocaleString("fr-FR") + " %"; }

    var totalLivraisons = livRows.reduce(function (a, r) { return a + (Number(r.nbLivraisons) || 0); }, 0);
    var totalRetard = retRows.reduce(function (a, r) { return a + (Number(r.nbLivraisonsRetard) || 0); }, 0);
    var tauxRetard = totalLivraisons ? Math.round((totalRetard / totalLivraisons) * 1000) / 10 : 0;
    var entreesAvecRetard = retRows.filter(function (r) { return (Number(r.nbLivraisonsRetard) || 0) > 0; }).length;
    var clientsSet = {};
    retRows.forEach(function (r) { DB.retardClientIds(r).forEach(function (id) { clientsSet[id] = true; }); });
    var tempsList = [];
    var motifsCount = {};
    retRows.forEach(function (r) {
      (r.clients || []).forEach(function (c) {
        var t = Number(c.tempsRetard);
        if (isFinite(t) && t > 0) tempsList.push(t);
        (c.justifications || []).forEach(function (key) { motifsCount[key] = (motifsCount[key] || 0) + 1; });
      });
    });
    var tempsMoyen = tempsList.length ? Math.round(tempsList.reduce(function (a, b) { return a + b; }, 0) / tempsList.length) : 0;
    var motifTop = Object.keys(motifsCount).sort(function (a, b) { return motifsCount[b] - motifsCount[a]; })[0];
    var motifTopLabel = motifTop ? ((DB.listeLabel("motifsRetard", motifTop) || "Justificatif supprimé") + " (" + motifsCount[motifTop] + ")") : "—";
    function kp(label, value, small) { return '<div class="pr-kpi"><div class="pr-kpi-label">' + label + '</div><div class="pr-kpi-value"' + (small ? ' style="font-size:14px;"' : '') + '>' + value + '</div></div>'; }

    var body = "";

    if (f.sections.kpis) {
      // Comparaison avec la période précédente de même durée (mêmes filtres).
      var nbJ = DB.daysBetweenIso(f.start, f.end) + 1;
      var pEnd = DB.isoAddDays(f.start, -1), pStart = DB.isoAddDays(pEnd, -(nbJ - 1));
      var pLiv = livraisonsInRange(pStart, pEnd).filter(matchesFilters);
      var pRet = retardsInRange(pStart, pEnd).filter(function (r) { var lv = DB.get("livraisons", r.livraisonId); return lv && matchesFilters(lv); });
      var pTotalLiv = pLiv.reduce(function (a, r) { return a + (Number(r.nbLivraisons) || 0); }, 0);
      var pTotalRet = pRet.reduce(function (a, r) { return a + (Number(r.nbLivraisonsRetard) || 0); }, 0);
      var pTaux = pTotalLiv ? Math.round((pTotalRet / pTotalLiv) * 1000) / 10 : null;
      var sub = function (txt) { return '<div class="pr-kpi-sub">' + txt + '</div>'; };
      var retSub = pTotalRet ? (function () { var p = Math.round((totalRetard - pTotalRet) / pTotalRet * 100); return '<div class="pr-kpi-sub ' + (p < 0 ? "up" : p > 0 ? "down" : "") + '">' + (p > 0 ? "▲ +" : p < 0 ? "▼ " : "= ") + p + ' % vs ' + DB.fmtDate(pStart) + ' – ' + DB.fmtDate(pEnd) + '</div>'; })() : sub("Pas de période de référence");
      var tauxSub = pTaux !== null ? sub("période précédente : " + pct1(pTaux)) : sub("retards ÷ livraisons");
      body += '<div class="pr-kpis">' +
          '<div class="pr-kpi"><div class="pr-kpi-label">Livraisons en retard</div><div class="pr-kpi-value">' + DB.fmtNum(totalRetard) + '</div>' + retSub + '</div>' +
          '<div class="pr-kpi"><div class="pr-kpi-label">Taux de retard</div><div class="pr-kpi-value">' + tauxRetard + ' %</div>' + tauxSub + '</div>' +
          kp("Entrées avec retard signalé", DB.fmtNum(entreesAvecRetard)) +
          kp("Clients touchés", DB.fmtNum(Object.keys(clientsSet).length)) +
        '</div>' +
        '<div class="pr-kpis">' +
          kp("Livraisons de la période", DB.fmtNum(totalLivraisons)) +
          kp("Temps de retard moyen", tempsList.length ? tempsMoyen + " min" : "—") +
          kp("Justificatif le plus fréquent", LM.escapeHtml(motifTopLabel), true) +
        '</div>';
    }

    if (f.sections.evolution) {
      var byDayR = {};
      retRows.forEach(function (r) {
        var lv = DB.get("livraisons", r.livraisonId);
        if (lv) byDayR[lv.date] = (byDayR[lv.date] || 0) + (Number(r.nbLivraisonsRetard) || 0);
      });
      var daysR = [];
      for (var dd = f.start; dd <= f.end && daysR.length < 400; dd = DB.isoAddDays(dd, 1)) daysR.push(dd);
      var withR = entreesAvecRetard, withoutR = Math.max(0, livRows.length - entreesAvecRetard);
      body += '<div class="pr-section-title">Évolution des retards</div>' +
        '<div class="pr-sub">Livraisons en retard par jour</div>' +
        LM.prColumns(daysR.map(function (iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); }), [{ name: "Livraisons en retard", color: COL.late, data: daysR.map(function (d) { return byDayR[d] || 0; }) }]) +
        '<div class="pr-sub">Entrées du journal avec / sans retard signalé</div>' +
        LM.prStack([{ label: "Entrées du journal", parts: [{ value: withoutR, color: COL.ontime, title: "Sans retard signalé" }, { value: withR, color: COL.late, title: "Avec retard signalé" }], text: withR + " / " + (withR + withoutR) }]) +
        '<div class="pr-legend"><span><i style="background:' + COL.ontime + ';"></i>Sans retard signalé</span><span><i style="background:' + COL.late + ';"></i>Avec retard signalé</span></div>';
    }

    if (f.sections.entrepots) {
      var byEnt = {};
      livRows.forEach(function (r) { var k = entrepotKey(r); if (!byEnt[k]) byEnt[k] = { label: entrepotLabel(r), n: 0, liv: 0 }; byEnt[k].liv += Number(r.nbLivraisons) || 0; });
      retRows.forEach(function (r) {
        var liv = DB.get("livraisons", r.livraisonId);
        if (!liv) return;
        var k = entrepotKey(liv);
        if (!byEnt[k]) byEnt[k] = { label: entrepotLabel(liv), n: 0, liv: 0 };
        byEnt[k].n += Number(r.nbLivraisonsRetard) || 0;
      });
      var entList = Object.keys(byEnt).map(function (k) { return byEnt[k]; }).filter(function (e) { return e.n > 0 || e.liv > 0; }).sort(function (a, b) { return b.n - a.n || b.liv - a.liv; });
      body += '<div class="pr-section-title">Retards par entrepôt</div>' +
        (entList.length ?
          LM.prBars(entList.map(function (e) { return { label: e.label, value: e.n, text: DB.fmtNum(e.n), color: COL.late }; })) +
          '<table class="pr-table"><thead><tr><th>Entrepôt</th><th class="num">Livraisons</th><th class="num">En retard</th><th class="num">Taux de retard</th></tr></thead><tbody>' +
            entList.map(function (e) { return '<tr><td>' + LM.escapeHtml(e.label) + '</td><td class="num">' + DB.fmtNum(e.liv) + '</td><td class="num">' + DB.fmtNum(e.n) + '</td><td class="num">' + (e.liv ? pct1(e.n / e.liv * 100) : "—") + '</td></tr>'; }).join("") +
          '</tbody></table>' : '<p class="pr-empty">Aucun retard signalé sur cette période.</p>');
    }

    if (f.sections.clients) {
      var byC = {};
      retRows.forEach(function (r) {
        var liv = DB.get("livraisons", r.livraisonId);
        (r.clients || []).forEach(function (c) {
          var g = byC[c.clientId] = byC[c.clientId] || { id: c.clientId, n: 0, minutes: 0, nbT: 0, last: "", motifs: {} };
          g.n++;
          var t = Number(c.tempsRetard);
          if (isFinite(t) && t > 0) { g.minutes += t; g.nbT++; }
          if (liv && liv.date > g.last) g.last = liv.date;
          (c.justifications || []).forEach(function (k) { g.motifs[k] = (g.motifs[k] || 0) + 1; });
        });
      });
      var clientList = Object.keys(byC).map(function (k) {
        var g = byC[k], cl = DB.get("clients", g.id) || {};
        var top = Object.keys(g.motifs).sort(function (a, b) { return g.motifs[b] - g.motifs[a]; })[0];
        return { nom: cl.nom || "Client supprimé", ville: cl.ville || "", dist: (cl.distanceKm !== "" && cl.distanceKm != null && isFinite(Number(cl.distanceKm))) ? Number(cl.distanceKm) : null, n: g.n, moy: g.nbT ? Math.round(g.minutes / g.nbT) : null, last: g.last, cause: top ? (DB.listeLabel("motifsRetard", top) || "") : "" };
      }).sort(function (a, b) { return b.n - a.n || a.nom.localeCompare(b.nom, "fr"); });
      body += '<div class="pr-section-title">Clients touchés (' + clientList.length + ')</div>' +
        (clientList.length ?
          LM.prBars(clientList.slice(0, 8).map(function (c) { return { label: c.nom, value: c.n, text: c.n, color: COL.late }; })) +
          '<table class="pr-table"><thead><tr><th>Client</th><th>Ville</th><th class="num">Distance</th><th class="num">Signalements</th><th class="num">Retard moyen</th><th>Cause principale</th><th>Dernier retard</th></tr></thead><tbody>' +
            clientList.map(function (c) { return '<tr><td>' + LM.escapeHtml(c.nom) + '</td><td>' + LM.escapeHtml(c.ville || "—") + '</td><td class="num">' + (c.dist !== null ? DB.fmtNum(c.dist) + " km" : "—") + '</td><td class="num">' + c.n + '</td><td class="num">' + (c.moy !== null ? c.moy + " min" : "—") + '</td><td>' + LM.escapeHtml(c.cause || "—") + '</td><td>' + (c.last ? DB.fmtDate(c.last) : "—") + '</td></tr>'; }).join("") +
          '</tbody></table>' : '<p class="pr-empty">Aucun client concerné sur cette période.</p>');
    }

    if (f.sections.motifs) {
      var byMotif = {};
      retRows.forEach(function (r) {
        (r.clients || []).forEach(function (c) {
          (c.justifications || []).forEach(function (key) {
            if (!byMotif[key]) byMotif[key] = { label: DB.listeLabel("motifsRetard", key) || "Justificatif supprimé", n: 0 };
            byMotif[key].n++;
          });
        });
      });
      var motifList = Object.keys(byMotif).map(function (k) { return byMotif[k]; }).sort(function (a, b) { return b.n - a.n; });
      body += '<div class="pr-section-title">Retards par justificatif</div>' +
        (motifList.length ?
          LM.prBars(motifList.map(function (m) { return { label: m.label, value: m.n, text: m.n }; })) :
          '<p class="pr-empty">Aucun justificatif renseigné sur cette période.</p>');
    }

    if (f.sections.analyse) {
      var A = LM.retardAnalysis(livRows);
      body += '<div class="pr-section-title">Temps de retard, distance et jours de la semaine</div>';
      if (!A.details.length) {
        body += '<p class="pr-empty">Aucun client en retard saisi sur cette période.</p>';
      } else {
        body += '<div class="pr-kpis">' + kp("Retard moyen", A.avg != null ? A.avg + " min" : "—") + kp("Retard maximum", A.max != null ? A.max + " min" : "—") + kp("Clients touchés", DB.fmtNum(A.nbClients)) + kp("Clients en retard 2 fois ou plus", DB.fmtNum(A.nbRecid)) + '</div>' +
          '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Temps de retard (clients par tranche)</div>' +
            LM.prBars(A.trLabels.map(function (l, i) { return { label: l, value: A.trCounts[i], text: A.trCounts[i], color: COL.late }; })) + '</div>' +
          '<div class="pr-avoid"><div class="pr-sub">Retards selon la distance du client</div>' +
            LM.prBars(A.distLabels.map(function (l, i) { return { label: l, value: A.distCounts[i], text: A.distCounts[i], color: COL.late }; })) + '</div></div>' +
          '<div class="pr-sub">Taux de retard par jour de la semaine</div>' +
          LM.prBars(A.wdLabels.map(function (l, i) { return { label: l, value: A.wdValues[i], text: pct1(A.wdValues[i]), color: COL.late }; }));
      }
    }

    if (f.sections.badge) {
      var AB = LM.retardAnalysis(livRows);
      body += '<div class="pr-section-title">Temporalité pour badger</div>' +
        '<p class="pr-desc" style="margin-bottom:8px;">Le livreur a-t-il badgé avant, pendant ou après le créneau de commande ? Clients en retard, répartition et retard moyen.</p>';
      if (!AB.details.length) body += '<p class="pr-empty">Aucun client en retard saisi sur cette période.</p>';
      else if (!AB.badgeKnown) body += '<p class="pr-empty">Aucune temporalité de badgeage renseignée sur la période (' + AB.details.length + ' client(s) en retard).</p>';
      else {
        body += '<div class="pr-two"><div class="pr-avoid">' +
            LM.prBars(AB.badge.map(function (b) { return { label: b.label, value: b.n, text: b.n + " (" + Math.round(b.n / AB.details.length * 100) + " %)", color: COL.late }; })) + '</div>' +
          '<div class="pr-avoid"><table class="pr-table"><thead><tr><th>Temporalité</th><th class="num">Clients</th><th class="num">Part</th><th class="num">Retard moyen</th><th class="num">Maximum</th></tr></thead><tbody>' +
            AB.badge.map(function (b) { return '<tr><td>' + LM.escapeHtml(b.label) + '</td><td class="num">' + b.n + '</td><td class="num">' + Math.round(b.n / AB.details.length * 100) + ' %</td><td class="num">' + (b.avg != null ? b.avg + ' min' : '—') + '</td><td class="num">' + (b.max != null ? b.max + ' min' : '—') + '</td></tr>'; }).join("") +
          '</tbody></table></div></div>';
      }
    }

    if (f.sections.distances) {
      var DR = distRetardAnalysis(livRows);
      body += '<div class="pr-section-title">Retards et distances</div>' +
        '<p class="pr-desc" style="margin-bottom:8px;">Km parcourus (journal des livraisons, qui incluent déjà les trajets vers les clients en retard) comparés au taux de retard, puis distance (fiche client) des clients en retard.</p>';
      if (!DR.n && !DR.cl.n) body += '<p class="pr-empty">Aucune entrée avec des km renseignés ni client en retard sur cette période.</p>';
      else {
        if (DR.n) {
          body += '<div class="pr-kpis">' + kp("Km moyens — avec retard", DR.kmWith != null ? f1(DR.kmWith) + " km" : "—") + kp("Km moyens — sans retard", DR.kmWithout != null ? f1(DR.kmWithout) + " km" : "—") +
              kp("Lien km ↔ taux de retard", (DR.rKm != null && DR.n >= 10) ? "r = " + (Math.round(DR.rKm * 100) / 100).toLocaleString("fr-FR") : "—") + kp("Distance moy. des clients en retard", DR.cl.avg != null ? f1(DR.cl.avg) + " km" : "—") + '</div>' +
            '<ul class="pr-desc" style="margin:0 0 10px;padding-left:16px;">' + DR.constats.map(function (c) { return '<li>' + LM.escapeHtml(c) + '</li>'; }).join("") + '</ul>' +
            '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Taux de retard par tranche de km</div>' +
              LM.prBars(DR.bins.filter(function (b) { return b.liv > 0; }).map(function (b) { return { label: b.label, value: b.taux, text: pct1(b.taux) + " (" + b.n + " entrées)", color: COL.late }; })) + '</div>' +
            '<div class="pr-avoid"><div class="pr-sub">Retard moyen par tranche de km (min)</div>' +
              LM.prBars(DR.bins.filter(function (b) { return b.liv > 0; }).map(function (b) { return { label: b.label, value: b.tempsAvg || 0, text: b.tempsAvg != null ? b.tempsAvg + " min" : "—", color: COL.late }; })) + '</div></div>' +
            '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Entrepôts</div><table class="pr-table"><thead><tr><th>Entrepôt</th><th class="num">Km / entrée</th><th class="num">Km / livr.</th><th class="num">Taux</th></tr></thead><tbody>' +
              DR.ents.map(function (g) { return '<tr><td>' + LM.escapeHtml(g.label) + '</td><td class="num">' + f1(g.kmEntry) + '</td><td class="num">' + f1(g.kmLiv) + '</td><td class="num">' + pct1(g.taux) + '</td></tr>'; }).join("") + '</tbody></table></div>' +
            '<div class="pr-avoid"><div class="pr-sub">Livreurs</div><table class="pr-table"><thead><tr><th>Livreur</th><th class="num">Km / entrée</th><th class="num">Km / livr.</th><th class="num">Taux</th></tr></thead><tbody>' +
              DR.livs.map(function (g) { return '<tr><td>' + LM.escapeHtml(g.label) + '</td><td class="num">' + f1(g.kmEntry) + '</td><td class="num">' + f1(g.kmLiv) + '</td><td class="num">' + pct1(g.taux) + '</td></tr>'; }).join("") + '</tbody></table></div></div>';
        } else body += '<p class="pr-empty">Aucune entrée avec des km renseignés : analyse « km du journal » indisponible.</p>';
        body += '<div class="pr-sub">Distance des clients en retard</div>';
        if (!DR.cl.nKnown) body += '<p class="pr-empty">Aucun client en retard avec une distance renseignée.</p>';
        else {
          body += '<p class="pr-desc" style="margin-bottom:6px;">' + DR.cl.nKnown + ' retard(s) avec distance connue sur ' + DR.cl.n + (DR.cl.avgAll != null ? ' · distance moyenne de tous les clients : ' + f1(DR.cl.avgAll) + ' km' : '') +
              (DR.cl.max ? ' · plus éloigné : ' + LM.escapeHtml(DR.cl.max.nom) + ' (' + f1(DR.cl.max.km) + ' km, ' + DB.fmtDate(DR.cl.max.date) + ')' : '') + '.</p>' +
            '<div class="pr-two"><div class="pr-avoid"><div class="pr-sub">Retard moyen selon la distance du client (min)</div>' +
              LM.prBars(DR.cl.bins.map(function (b) { return { label: b.label, value: b.tempsAvg || 0, text: (b.tempsAvg != null ? b.tempsAvg + " min" : "—") + " (" + b.n + ")", color: COL.late }; })) + '</div>' +
            '<div class="pr-avoid"><table class="pr-table"><thead><tr><th>Client le plus éloigné</th><th class="num">Distance</th><th class="num">Retards</th><th class="num">Retard moyen</th></tr></thead><tbody>' +
              DR.cl.top.map(function (g) { return '<tr><td>' + LM.escapeHtml(g.nom) + '</td><td class="num">' + f1(g.km) + ' km</td><td class="num">' + g.n + '</td><td class="num">' + (g.tempsAvg != null ? g.tempsAvg + ' min' : '—') + '</td></tr>'; }).join("") + '</tbody></table></div></div>';
        }
      }
    }

    if (f.sections.recidivistes) {
      var alertes = DB.planningAlertes(f.start, f.end);
      var fatigue = {};
      alertes.consecutifs.concat(alertes.reposInsuffisant).forEach(function (a) { fatigue[a.livreurId + "|" + a.date] = true; });
      var totalLiv = {};
      livRows.forEach(function (r) { if (r.livreurId) totalLiv[r.livreurId] = (totalLiv[r.livreurId] || 0) + (Number(r.nbLivraisons) || 0); });
      var byLivR = {};
      retRows.forEach(function (r) {
        var liv = DB.get("livraisons", r.livraisonId);
        if (!liv || !liv.livreurId) return;
        var g = byLivR[liv.livreurId] = byLivR[liv.livreurId] || { id: liv.livreurId, n: 0, fatigue: 0, last: "", motifs: {} };
        g.n++;
        if (fatigue[liv.livreurId + "|" + liv.date]) g.fatigue++;
        if (liv.date > g.last) g.last = liv.date;
        (r.clients || []).forEach(function (c) { (c.justifications || []).forEach(function (k) { g.motifs[k] = (g.motifs[k] || 0) + 1; }); });
      });
      var recList = Object.keys(byLivR).map(function (k) { return byLivR[k]; }).filter(function (g) { return g.n >= RECIDIVE_SEUIL; }).sort(function (a, b) { return b.n - a.n; });
      body += '<div class="pr-section-title">Livreurs récidivistes</div>' +
        '<p class="pr-desc" style="margin-bottom:8px;">Livreurs avec ' + RECIDIVE_SEUIL + ' retards signalés ou plus sur la période, croisés avec leur planning (jours consécutifs, repos).</p>' +
        (recList.length ?
          '<table class="pr-table"><thead><tr><th>Livreur</th><th class="num">Retards</th><th class="num">Taux</th><th>Cause la plus fréquente</th><th>Jours de fatigue</th><th>Dernier retard</th></tr></thead><tbody>' +
            recList.map(function (g) {
              var top = Object.keys(g.motifs).sort(function (a, b) { return g.motifs[b] - g.motifs[a]; })[0];
              var taux = totalLiv[g.id] ? g.n / totalLiv[g.id] * 100 : 0;
              return '<tr><td>' + LM.escapeHtml(DB.livreurNom(g.id) || "Livreur supprimé") + '</td><td class="num">' + g.n + '</td><td class="num">' + pct1(taux) + '</td><td>' + (top ? LM.escapeHtml(DB.listeLabel("motifsRetard", top) || "—") : "—") + '</td><td>' + (g.fatigue ? '<span class="pr-badge pr-badge-warning">' + g.fatigue + ' sur ' + g.n + '</span>' : "0") + '</td><td>' + DB.fmtDate(g.last) + '</td></tr>';
            }).join("") + '</tbody></table>' :
          '<p class="pr-empty">Aucun livreur n\'a atteint ' + RECIDIVE_SEUIL + ' retards signalés sur la période.</p>');
    }

    if (f.sections.detail) {
      var detailRows = livRows.slice();
      if (f.onlySignaled) {
        detailRows = detailRows.filter(function (r) { var ret = DB.retardPourLivraison(r.id); return ret && (Number(ret.nbLivraisonsRetard) || 0) > 0; });
      }
      detailRows.sort(function (a, b) { return a.date.localeCompare(b.date); });
      body += '<div class="pr-section-title">Détail des signalements (' + detailRows.length + ')</div>' +
        (detailRows.length ?
          '<table class="pr-table"><thead><tr><th>Date</th><th>Entrepôt</th><th>Livreur</th><th class="num">Livr.</th><th>Retard signalé</th><th>Clients concernés (retard · créneau · badge · justificatifs)</th><th>Commentaire</th></tr></thead><tbody>' +
            detailRows.map(function (r) {
              var ret = DB.retardPourLivraison(r.id);
              var n = ret ? (Number(ret.nbLivraisonsRetard) || 0) : 0;
              var clientsHtml = ret && ret.clients && ret.clients.length ? ret.clients.map(function (c) {
                var bits = [];
                if (c.tempsRetard != null && c.tempsRetard !== "") bits.push(c.tempsRetard + " min");
                if (c.heureDebut || c.heureFin) bits.push((c.heureDebut || "?") + "–" + (c.heureFin || "?"));
                if (c.temporaliteBadge) bits.push("badge : " + (DB.listeLabel("temporalitesBadge", c.temporaliteBadge) || "valeur supprimée").toLowerCase());
                var js = (c.justifications || []).map(function (k) { return DB.listeLabel("motifsRetard", k) || "Justificatif supprimé"; });
                if (js.length) bits.push(js.join(", "));
                return '<div><strong>' + LM.escapeHtml(DB.clientNom(c.clientId) || "Client supprimé") + '</strong>' + (bits.length ? ' <span class="pr-desc">' + LM.escapeHtml(bits.join(" · ")) + '</span>' : '') + '</div>';
              }).join("") : '<span class="pr-desc">—</span>';
              var statut = ret && ret.aucunRetard ? '<span class="pr-badge pr-badge-success">Aucun retard</span>' : (n > 0 ? '<span class="pr-badge pr-badge-warning">' + n + ' en retard</span>' : '<span class="pr-desc">Aucun</span>');
              return '<tr>' +
                '<td>' + DB.fmtDate(r.date) + '</td>' +
                '<td>' + LM.escapeHtml(entrepotLabel(r)) + '</td>' +
                '<td>' + LM.escapeHtml(livreurLabel(r)) + '</td>' +
                '<td class="num">' + DB.fmtNum(r.nbLivraisons) + '</td>' +
                '<td>' + statut + '</td>' +
                '<td>' + clientsHtml + '</td>' +
                '<td>' + (ret && ret.commentaire ? '<span class="pr-desc">' + LM.escapeHtml(ret.commentaire) + '</span>' : '') + '</td>' +
              '</tr>';
            }).join("") +
          '</tbody></table>' : '<p class="pr-empty">Aucune entrée ne correspond aux filtres sélectionnés.</p>');
    }

    LM.printReport("Suivi des retards", body, { subtitle: subtitle });
  }

  // ------------------------------------------------------------------
  // Pop-up "Gérer les retards" pour une entrée du journal : nombre de livraisons en retard et
  // clients concernés. Présentation identique au pop-up « Saisie manuelle » d'Analyse : clients à
  // gauche (recherche + cartes), détail du client sélectionné à droite. Un client inconnu peut être
  // créé sans quitter la pop-up (formulaire dans le volet de droite).
  // ------------------------------------------------------------------
  function openRetardForm(livraisonRow, onSaved) {
    var existing = DB.retardPourLivraison(livraisonRow.id);
    var maxN = Number(livraisonRow.nbLivraisons) || 0;
    var nbAvance = Number(livraisonRow.nbEnAvance) || 0;
    var nbALHeure = Number(livraisonRow.nbALHeure) || 0;
    var PRESETS = [5, 10, 15, 30, 45, 60];

    // Brouillon : chaque client porte son temps de retard, son créneau de commande et jusqu'à
    // 3 justificatifs (liste personnalisable depuis Annexes).
    var selectedClients = (existing && Array.isArray(existing.clients)) ? existing.clients.map(function (c) {
      return { clientId: c.clientId, tempsRetard: (c.tempsRetard != null ? c.tempsRetard : null), heureDebut: c.heureDebut || "", heureFin: c.heureFin || "", temporaliteBadge: c.temporaliteBadge || "", justifications: Array.isArray(c.justifications) ? c.justifications.slice() : [] };
    }) : [];
    var aucunRetard = !!(existing && existing.aucunRetard);
    var nbRetards = existing ? (Number(existing.nbLivraisonsRetard) || 0) : 0;
    var commentaire = existing ? (existing.commentaire || "") : "";
    var activeId = selectedClients.length ? selectedClients[0].clientId : null;
    var creating = null; // { nom } quand le formulaire « nouveau client » est affiché à droite
    var pendingRm = null;
    var modalEl = null;

    function q(sel) { return modalEl.querySelector(sel); }
    function find(id) { for (var i = 0; i < selectedClients.length; i++) { if (selectedClients[i].clientId === id) return selectedClients[i]; } return null; }
    function plural(n, w) { return n + " " + w + (n > 1 ? "s" : ""); }
    function distTxt(c) { return (c && c.distanceKm !== "" && c.distanceKm != null && isFinite(Number(c.distanceKm))) ? DB.fmtNum(Number(c.distanceKm)) + " km" : ""; }
    function addrTxt(c) { return c ? [c.adresse, c.codePostal, c.ville].filter(Boolean).join(" ") : ""; }
    function creneauTxt(sc) { return (sc.heureDebut || sc.heureFin) ? (sc.heureDebut || "?") + "–" + (sc.heureFin || "?") : ""; }

    LM.openModal({
      title: "Retards — " + DB.fmtDate(livraisonRow.date),
      wide: true,
      bodyHtml:
        '<div class="rt-context">' +
          '<span class="rt-ctx-main">' + LM.icon("entrepot") + ' <strong>' + LM.escapeHtml(entrepotLabel(livraisonRow)) + '</strong></span>' +
          ((livraisonRow.livreurId || livraisonRow.livreurNom) ? '<span class="rt-ctx-item">' + LM.icon("livreur") + ' ' + LM.escapeHtml(livreurLabel(livraisonRow)) + '</span>' : '') +
          '<span class="rt-ctx-item"><strong>' + DB.fmtNum(maxN) + '</strong> livraison' + (maxN > 1 ? 's' : '') + '</span>' +
          (nbAvance ? '<span class="badge badge-info">' + DB.fmtNum(nbAvance) + ' en avance</span>' : '') +
          (nbALHeure ? '<span class="badge badge-success">' + DB.fmtNum(nbALHeure) + ' à l\'heure</span>' : '') +
        '</div>' +
        '<div class="rt-bar">' +
          '<label class="checkbox-row rt-none"><input type="checkbox" id="rtNone"' + (aucunRetard ? ' checked' : '') + ' /><span>Aucun retard sur cette entrée</span></label>' +
          '<div class="field mb-0 rt-nb" id="rtNbWrap"><label>Livraisons en retard</label><input type="number" id="rtNb" min="0" max="' + maxN + '" value="' + nbRetards + '" /></div>' +
          '<div class="field mb-0 rt-comment"><label>Commentaire <span class="text-faint" style="font-weight:500;">(optionnel)</span></label><input type="text" id="rtComment" value="' + LM.escapeHtml(commentaire) + '" placeholder="ex : route barrée, panne du véhicule…" /></div>' +
        '</div>' +
        '<div class="sm-ent-hint rt-hint" id="rtHint"></div>' +
        '<div id="rtBody"></div>',
      footerHtml:
        '<span class="sm-summary" id="rtSummary"></span>' +
        (existing ? '<button type="button" class="btn btn-danger" id="rtDelete">Supprimer le signalement</button>' : '') +
        '<button type="button" class="btn btn-secondary" id="rtCancel">Annuler</button>' +
        '<button type="button" class="btn btn-primary" id="rtSave">' + LM.icon("check") + ' Enregistrer</button>',
      onMount: function (modal) {
        modalEl = modal;
        modal.classList.add("modal-saisie");
        q("#rtNone").addEventListener("change", function (e) { aucunRetard = e.target.checked; renderBody(); renderMeta(); });
        q("#rtNb").addEventListener("input", function (e) { var v = Number(e.target.value); nbRetards = (e.target.value === "" || !isFinite(v) || v < 0) ? 0 : v; renderMeta(); });
        q("#rtComment").addEventListener("input", function (e) { commentaire = e.target.value; });
        q("#rtCancel").addEventListener("click", LM.closeModal);
        q("#rtSave").addEventListener("click", save);
        if (existing) {
          q("#rtDelete").addEventListener("click", function () {
            LM.confirmDialog("Supprimer ce signalement de retard ?", function () {
              DB.removeRetard(livraisonRow.id);
              DB.logHistorique("Retards", "suppression", "Suppression signalement de retard : livraison du " + DB.fmtDate(livraisonRow.date) + " (" + (livraisonRow.livreurNom || "livreur inconnu") + ")");
              LM.toast("Signalement supprimé.", "success");
              LM.closeModal();
              if (typeof onSaved === "function") onSaved();
            });
          });
        }
        renderBody();
        renderMeta();
      }
    });

    // ---------------------------------------------------------------- bandeau, aide et résumé
    function renderMeta() {
      q("#rtNbWrap").style.display = aucunRetard ? "none" : "";
      var hint = q("#rtHint");
      if (aucunRetard) { hint.innerHTML = '<span class="sm-ent-hint-ok">Cette entrée sera enregistrée « sans retard ».</span>'; }
      else if (nbRetards > maxN) { hint.innerHTML = '<span class="sm-ent-hint-bad">Plus de retards (' + nbRetards + ') que de livraisons sur cette entrée (' + maxN + ').</span>'; }
      else if (selectedClients.length > nbRetards) {
        hint.innerHTML = plural(selectedClients.length, "client") + ' saisi' + (selectedClients.length > 1 ? 's' : '') + ' pour ' + plural(nbRetards, "retard") + ' déclaré' + (nbRetards > 1 ? 's' : '') + '. ' +
          (selectedClients.length <= maxN ? '<button type="button" class="sm-link" id="rtFixNb">Déclarer ' + plural(selectedClients.length, "retard") + '</button>' : '');
        var fx = q("#rtFixNb");
        if (fx) fx.addEventListener("click", function () { nbRetards = selectedClients.length; q("#rtNb").value = nbRetards; renderMeta(); });
      } else if (nbRetards === 0 && !selectedClients.length) { hint.innerHTML = 'Indiquez le nombre de livraisons en retard, puis ajoutez les clients concernés.'; }
      else { hint.innerHTML = '<span class="sm-ent-hint-ok">' + plural(nbRetards, "retard") + ' sur ' + plural(maxN, "livraison") + (selectedClients.length ? ' ✓' : '') + '</span>'; }

      var withTime = selectedClients.filter(function (sc) { return sc.tempsRetard != null; });
      var avg = withTime.length ? Math.round(withTime.reduce(function (s, sc) { return s + sc.tempsRetard; }, 0) / withTime.length) : null;
      var mx = withTime.length ? Math.max.apply(null, withTime.map(function (sc) { return sc.tempsRetard; })) : null;
      q("#rtSummary").innerHTML = aucunRetard ? '<strong>Aucun retard</strong>' :
        '<strong>' + plural(selectedClients.length, "client") + '</strong>' + (avg != null ? ' · retard moyen <strong>' + avg + ' min</strong> · maximum <strong>' + mx + ' min</strong>' : '');
    }

    // ---------------------------------------------------------------- corps : clients (gauche) / détail (droite)
    function renderBody() {
      var body = q("#rtBody");
      if (aucunRetard) {
        body.innerHTML = '<div class="sm-frame rt-none-frame"><div class="sm-empty">Cette entrée est marquée « sans retard ».<br />Décochez la case ci-dessus pour saisir des clients en retard.</div></div>';
        return;
      }
      body.innerHTML =
        '<div class="sm-cols">' +
          '<div class="sm-col">' +
            '<label class="sm-label">Clients en retard</label>' +
            '<div class="sm-search"><span class="sm-search-ic">' + LM.icon("search") + '</span><input type="text" class="sm-input" id="rtClientSearch" placeholder="Rechercher par nom, adresse ou téléphone…" autocomplete="off" /><div class="sm-drop" id="rtClientDrop" hidden></div></div>' +
            '<div class="sm-frame" id="rtCards"></div>' +
          '</div>' +
          '<div class="sm-col" id="rtRight"></div>' +
        '</div>';
      renderCards();
      renderRight();
      LM.searchDrop(q("#rtClientSearch"), q("#rtClientDrop"), clientItems, pickClient, { extra: newClientExtra });
    }

    function clientItems() {
      return DB.list("clients").filter(function (c) { return !find(c.id); }).map(function (c) {
        var bits = [addrTxt(c), distTxt(c)].filter(Boolean);
        return { id: c.id, label: c.nom, sub: bits.join(" · "), hay: [c.adresse, c.ville, c.codePostal, c.telephone, c.contact].filter(Boolean).join(" ") };
      }).sort(function (a, b) { return a.label.localeCompare(b.label, "fr"); });
    }
    function newClientExtra(raw) {
      var name = (raw || "").toString().trim();
      if (!name || DB.resolveClientByName(name)) return [];
      return [{ id: "__new__", extra: true, label: "Créer le client « " + name + " »", sub: "Nouvelle fiche dans l'annuaire", newName: name }];
    }
    function pickClient(item) {
      q("#rtClientSearch").value = "";
      if (item.id === "__new__") { creating = { nom: item.newName }; pendingRm = null; renderCards(); renderRight(); var n = q("#ncNom"); if (n) { n.focus(); n.select(); } return; }
      addClient(item.id);
    }
    function addClient(id) {
      if (find(id)) { activeId = id; renderCards(); renderRight(); return; }
      selectedClients.unshift({ clientId: id, tempsRetard: null, heureDebut: "", heureFin: "", temporaliteBadge: "", justifications: [] });
      activeId = id; creating = null; pendingRm = null;
      renderCards(); renderRight(); renderMeta();
      var t = q("#rtTemps"); if (t) t.focus();
    }

    function renderCards() {
      var frame = q("#rtCards");
      if (!frame) return;
      if (!selectedClients.length) {
        frame.innerHTML = '<div class="sm-empty">Aucun client pour cette entrée.<br />Recherchez un client ci-dessus pour l\'ajouter.</div>';
        return;
      }
      frame.innerHTML = selectedClients.map(function (sc) {
        var c = DB.get("clients", sc.clientId);
        var nom = c ? c.nom : "Client supprimé";
        var bits = [];
        if (sc.tempsRetard != null) bits.push(sc.tempsRetard + " min");
        if (creneauTxt(sc)) bits.push(creneauTxt(sc));
        if (sc.temporaliteBadge) bits.push("Badge : " + (DB.listeLabel("temporalitesBadge", sc.temporaliteBadge) || "supprimée").toLowerCase());
        if (sc.justifications.length) bits.push(plural(sc.justifications.length, "justificatif"));
        var armed = pendingRm === sc.clientId;
        return '<div class="sm-liv' + (sc.clientId === activeId && !creating ? ' active' : '') + (sc.tempsRetard == null ? ' sm-liv-empty' : '') + '" data-rtcl="' + sc.clientId + '" tabindex="0" role="button">' +
          '<div class="sm-liv-main"><span class="sm-liv-name">' + LM.escapeHtml(nom) + '</span>' +
          '<span class="sm-liv-meta">' + (bits.length ? LM.escapeHtml(bits.join(" · ")) : 'Temps de retard à renseigner') + '</span></div>' +
          (armed ? '<button type="button" class="sm-x sm-x-confirm" data-rtclrm="' + sc.clientId + '">Retirer ?</button>'
                 : '<button type="button" class="sm-x" data-rtclrm="' + sc.clientId + '" title="Retirer ce client">' + LM.icon("close") + '</button>') +
          '</div>';
      }).join("");
      frame.querySelectorAll("[data-rtcl]").forEach(function (card) {
        function select() { activeId = card.getAttribute("data-rtcl"); creating = null; pendingRm = null; renderCards(); renderRight(); }
        card.addEventListener("click", select);
        card.addEventListener("keydown", function (e) { if (e.target === card && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); select(); } });
      });
      frame.querySelectorAll("[data-rtclrm]").forEach(function (b) {
        b.addEventListener("click", function (e) {
          e.stopPropagation();
          var id = b.getAttribute("data-rtclrm");
          var sc = find(id);
          if (!sc) return;
          var hasData = sc.tempsRetard != null || sc.heureDebut || sc.heureFin || sc.temporaliteBadge || sc.justifications.length;
          if (hasData && pendingRm !== id) { pendingRm = id; renderCards(); return; }
          selectedClients = selectedClients.filter(function (x) { return x.clientId !== id; });
          if (activeId === id) activeId = selectedClients.length ? selectedClients[0].clientId : null;
          pendingRm = null;
          renderCards(); renderRight(); renderMeta();
        });
      });
    }

    // ---------------------------------------------------------------- détail du client sélectionné
    function renderRight() {
      var host = q("#rtRight");
      if (!host) return;
      if (creating) { renderNewClient(host); return; }
      var sc = activeId ? find(activeId) : null;
      if (!sc) {
        host.innerHTML = '<label class="sm-label">Détail du retard</label><div class="sm-frame"><div class="sm-empty">' + (selectedClients.length ? 'Cliquez sur un client dans le cadre de gauche<br />pour renseigner son retard.' : 'Ajoutez un client à gauche pour commencer.<br />Un client inconnu peut être créé directement.') + '</div></div>';
        return;
      }
      var c = DB.get("clients", sc.clientId);
      var info = [addrTxt(c), distTxt(c), c && c.telephone].filter(Boolean);
      host.innerHTML =
        '<label class="sm-label">Détail du retard <span class="sm-label-sub">— ' + LM.escapeHtml(c ? c.nom : "Client supprimé") + '</span></label>' +
        '<div class="sm-frame rt-detail">' +
          '<div class="rt-client-info">' + (info.length ? LM.escapeHtml(info.join("  ·  ")) : '<span class="text-faint">Aucune adresse renseignée pour ce client.</span>') + '</div>' +
          '<div class="sm-ent"><div class="field mb-0"><label class="rt-lab">Temps de retard (minutes)</label>' +
            '<input type="number" min="0" id="rtTemps" value="' + (sc.tempsRetard != null ? sc.tempsRetard : "") + '" placeholder="ex : 20" />' +
            '<div class="rt-presets">' + PRESETS.map(function (m) { return '<button type="button" class="cl-chip' + (sc.tempsRetard === m ? ' active' : '') + '" data-rtpreset="' + m + '">' + m + ' min</button>'; }).join("") + '</div>' +
          '</div></div>' +
          '<div class="sm-ent"><div class="rt-two">' +
            '<div class="field mb-0"><label class="rt-lab">Début de commande</label><input type="time" id="rtHdeb" value="' + LM.escapeHtml(sc.heureDebut || "") + '" /></div>' +
            '<div class="field mb-0"><label class="rt-lab">Fin de commande</label><input type="time" id="rtHfin" value="' + LM.escapeHtml(sc.heureFin || "") + '" /></div>' +
          '</div><div class="sm-ent-hint" id="rtCreneauHint"></div></div>' +
          '<div class="sm-ent"><div class="field mb-0"><label class="rt-lab">Temporalité pour badger</label>' +
            '<select id="rtBadge">' + badgeOptions(sc.temporaliteBadge) + '</select>' +
            '<div class="sm-ent-hint"><span class="text-faint">Le livreur a-t-il badgé avant, pendant ou après le créneau de commande ? (optionnel — liste modifiable dans Annexes)</span></div></div></div>' +
          '<div class="sm-ent"><label class="rt-lab">Justificatifs <span class="text-faint" style="font-weight:500;">(3 maximum)</span></label>' +
            '<div class="sm-search"><span class="sm-search-ic">' + LM.icon("search") + '</span><input type="text" class="sm-input" id="rtMotifSearch" autocomplete="off" placeholder="' + (sc.justifications.length >= 3 ? 'Maximum de 3 justificatifs atteint' : 'Rechercher un justificatif…') + '"' + (sc.justifications.length >= 3 ? ' disabled' : '') + ' /><div class="sm-drop" id="rtMotifDrop" hidden></div></div>' +
            '<div class="rt-motifs" id="rtMotifs"></div>' +
          '</div>' +
          (selectedClients.length > 1 ? '<button type="button" class="btn btn-secondary btn-sm rt-copy" id="rtCopy" title="Reporte les justificatifs et le créneau de commande de ce client sur les autres clients (uniquement dans leurs champs vides)">' + LM.icon("copy") + ' Copier justificatifs et créneau vers les autres clients</button>' : '') +
        '</div>';
      renderMotifs(sc);
      renderCreneauHint(sc);

      var temps = q("#rtTemps");
      temps.addEventListener("input", function () {
        var v = Number(temps.value);
        sc.tempsRetard = (temps.value === "" || !isFinite(v) || v < 0) ? null : v;
        host.querySelectorAll("[data-rtpreset]").forEach(function (b) { b.classList.toggle("active", Number(b.getAttribute("data-rtpreset")) === sc.tempsRetard); });
        renderCards(); renderMeta();
      });
      host.querySelectorAll("[data-rtpreset]").forEach(function (b) {
        b.addEventListener("click", function () {
          sc.tempsRetard = Number(b.getAttribute("data-rtpreset"));
          temps.value = sc.tempsRetard;
          host.querySelectorAll("[data-rtpreset]").forEach(function (x) { x.classList.toggle("active", x === b); });
          renderCards(); renderMeta();
        });
      });
      q("#rtBadge").addEventListener("change", function (e) { sc.temporaliteBadge = e.target.value || ""; renderCards(); });
      q("#rtHdeb").addEventListener("input", function (e) { sc.heureDebut = e.target.value || ""; renderCreneauHint(sc); renderCards(); });
      q("#rtHfin").addEventListener("input", function (e) { sc.heureFin = e.target.value || ""; renderCreneauHint(sc); renderCards(); });
      LM.searchDrop(q("#rtMotifSearch"), q("#rtMotifDrop"), function () {
        return DB.listeItems("motifsRetard").filter(function (m) { return sc.justifications.indexOf(m.key) === -1; }).map(function (m) { return { id: m.key, label: m.label }; });
      }, function (it) {
        if (sc.justifications.length >= 3) return;
        sc.justifications.push(it.id);
        renderRight(); renderCards();
        var ms = q("#rtMotifSearch"); if (ms && !ms.disabled) ms.focus();
      });
      var copy = q("#rtCopy");
      if (copy) copy.addEventListener("click", function () {
        var n = 0;
        selectedClients.forEach(function (o) {
          if (o === sc) return;
          var touched = false;
          sc.justifications.forEach(function (k) { if (o.justifications.length < 3 && o.justifications.indexOf(k) === -1) { o.justifications.push(k); touched = true; } });
          if (!o.heureDebut && sc.heureDebut) { o.heureDebut = sc.heureDebut; touched = true; }
          if (!o.heureFin && sc.heureFin) { o.heureFin = sc.heureFin; touched = true; }
          if (!o.temporaliteBadge && sc.temporaliteBadge) { o.temporaliteBadge = sc.temporaliteBadge; touched = true; }
          if (touched) n++;
        });
        renderCards();
        LM.toast(n ? "Informations copiées vers " + plural(n, "autre client") + "." : "Rien à copier (champs déjà remplis ou vides).", n ? "success" : "info");
      });
    }

    function badgeOptions(cur) {
      var items = DB.listeItems("temporalitesBadge");
      var html = '<option value="">— Non renseignée —</option>';
      var found = !cur;
      items.forEach(function (it) { if (it.key === cur) found = true; html += '<option value="' + LM.escapeHtml(it.key) + '"' + (it.key === cur ? ' selected' : '') + '>' + LM.escapeHtml(it.label) + '</option>'; });
      if (!found) html += '<option value="' + LM.escapeHtml(cur) + '" selected>Valeur supprimée</option>';
      return html;
    }

    function renderCreneauHint(sc) {
      var h = q("#rtCreneauHint");
      if (!h) return;
      if (sc.heureDebut && sc.heureFin && sc.heureFin <= sc.heureDebut) h.innerHTML = '<span class="sm-ent-hint-bad">L\'heure de fin doit être postérieure à l\'heure de début.</span>';
      else h.innerHTML = '<span class="text-faint">Créneau pendant lequel le client a passé / attendu sa commande (optionnel).</span>';
    }

    function renderMotifs(sc) {
      var el = q("#rtMotifs");
      if (!el) return;
      if (!sc.justifications.length) { el.innerHTML = '<span class="text-faint text-sm">Aucun justificatif renseigné.</span>'; return; }
      el.innerHTML = sc.justifications.map(function (k) {
        return '<div class="rt-motif"><span>' + LM.escapeHtml(DB.listeLabel("motifsRetard", k) || "Justificatif supprimé") + '</span><button type="button" class="sm-x" data-rtmotifrm="' + LM.escapeHtml(k) + '" title="Retirer">' + LM.icon("close") + '</button></div>';
      }).join("");
      el.querySelectorAll("[data-rtmotifrm]").forEach(function (b) {
        b.addEventListener("click", function () {
          var k = b.getAttribute("data-rtmotifrm");
          sc.justifications = sc.justifications.filter(function (x) { return x !== k; });
          renderRight(); renderCards();
        });
      });
    }

    // ---------------------------------------------------------------- création d'un nouveau client (volet de droite)
    function renderNewClient(host) {
      host.innerHTML =
        '<label class="sm-label">Nouveau client</label>' +
        '<div class="sm-frame rt-detail">' +
          '<p class="text-sm" style="margin:0;">Ce client n\'existe pas encore dans l\'annuaire. Une fois créé, il sera ajouté à la liste de gauche.</p>' +
          '<div class="sm-ent">' +
            '<div class="field"><label>Nom du client *</label><input type="text" id="ncNom" value="' + LM.escapeHtml(creating.nom || "") + '" /></div>' +
            '<div class="rt-two"><div class="field"><label>Contact référent</label><input type="text" id="ncContact" /></div><div class="field"><label>Téléphone</label><input type="text" id="ncTelephone" /></div></div>' +
            '<div class="field"><label>Adresse</label><input type="text" id="ncAdresse" placeholder="N°, rue…" /></div>' +
            '<div class="rt-two"><div class="field mb-0"><label>Ville</label><input type="text" id="ncVille" /></div><div class="field mb-0"><label>Distance (km)</label><input type="text" inputmode="decimal" id="ncDistance" placeholder="Ex : 12,5" /></div></div>' +
          '</div>' +
          '<div class="flex gap-10"><button type="button" class="btn btn-primary btn-sm" id="btnCreateNewClient">' + LM.icon("check") + ' Créer et ajouter</button><button type="button" class="btn btn-ghost btn-sm" id="btnCancelNewClient">Annuler</button></div>' +
        '</div>';
      q("#btnCancelNewClient").addEventListener("click", function () { creating = null; renderCards(); renderRight(); });
      host.querySelectorAll("input").forEach(function (inp) {
        inp.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); q("#btnCreateNewClient").click(); } });
      });
      q("#btnCreateNewClient").addEventListener("click", function () {
        var nom = q("#ncNom").value.toString().trim();
        if (!nom) { LM.toast("Le nom du client est obligatoire.", "danger"); return; }
        var distRaw = q("#ncDistance").value.toString().trim().replace(",", ".");
        var distKm = "";
        if (distRaw !== "") {
          var dn = Number(distRaw);
          if (isNaN(dn) || dn < 0) { LM.toast("La distance doit être un nombre positif (en km).", "danger"); return; }
          distKm = Math.round(dn * 100) / 100;
        }
        var already = DB.resolveClientByName(nom);
        if (already) {
          LM.toast("Ce client existait déjà : ajouté à la liste.", "info");
          creating = null; addClient(already.id);
          return;
        }
        var created = DB.add("clients", {
          nom: nom,
          contact: q("#ncContact").value.toString().trim(),
          telephone: q("#ncTelephone").value.toString().trim(),
          email: "",
          adresse: q("#ncAdresse").value.toString().trim(),
          codePostal: "",
          ville: q("#ncVille").value.toString().trim(),
          distanceKm: distKm,
          notes: ""
        });
        DB.logHistorique("Clients", "ajout", "Ajout client : " + nom);
        LM.toast("Client « " + nom + " » créé et ajouté.", "success");
        creating = null;
        addClient(created.id);
      });
    }

    // ---------------------------------------------------------------- enregistrement
    function save() {
      var n = 0;
      if (!aucunRetard) {
        n = nbRetards;
        if (n > maxN) { LM.toast("Le nombre de retards ne peut pas dépasser le nombre de livraisons de cette entrée (" + maxN + ").", "danger"); return; }
        var badHeure = selectedClients.filter(function (sc) { return sc.heureDebut && sc.heureFin && sc.heureFin <= sc.heureDebut; })[0];
        if (badHeure) {
          activeId = badHeure.clientId; creating = null; renderCards(); renderRight();
          LM.toast("L'heure de fin de commande doit être postérieure à l'heure de début (" + (DB.clientNom(badHeure.clientId) || "client") + ").", "danger");
          return;
        }
      }
      var patch = {
        nbLivraisonsRetard: n,
        aucunRetard: aucunRetard,
        clients: aucunRetard ? [] : selectedClients.map(function (sc) {
          return { clientId: sc.clientId, tempsRetard: sc.tempsRetard, heureDebut: sc.heureDebut || "", heureFin: sc.heureFin || "", temporaliteBadge: sc.temporaliteBadge || "", justifications: (sc.justifications || []).slice() };
        }),
        commentaire: (commentaire || "").toString().trim()
      };
      DB.upsertRetard(livraisonRow.id, patch);
      DB.logHistorique("Retards", existing ? "modification" : "ajout", (existing ? "Modification" : "Ajout") + " signalement de retard : livraison du " + DB.fmtDate(livraisonRow.date) + " (" + (livraisonRow.livreurNom || "livreur inconnu") + ") -> " + (aucunRetard ? "aucun retard" : (n + " en retard")));
      LM.toast("Retard enregistré.", "success");
      LM.closeModal();
      if (typeof onSaved === "function") onSaved();
    }
  }

  function kpiR(iconName, label, value) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }

  // Exposée via window.LMApp.openRetardForm pour être réutilisée par d'autres pages (ex :
  // Performance livreurs) sans dépendre du render() propre à cette page : l'appelant fournit son
  // propre callback onSaved plutôt que de coder en dur un rafraîchissement de la page Retards.
  window.LMApp = window.LMApp || {};
  window.LMApp.openRetardForm = openRetardForm;
})();


/* ==== js/historique.js ==== */
/*! historique.js - Journal d'activité : liste chronologique des actions effectuées dans
    l'application (ajouts, modifications, suppressions), alimentée par DB.logHistorique()
    depuis les autres pages. Filtrable, avec suppression ligne par ligne ou purge complète. */
(function () {
  "use strict";

  var PAGE_SIZE = 25;
  var searchQuery = "";
  var pageFilter = "";
  var actionFilter = "";
  var dateStart = "";
  var dateEnd = "";
  var histPage = 1;

  var ACTION_LABELS = { ajout: "Ajout", modification: "Modification", suppression: "Suppression" };
  var ACTION_CLS = { ajout: "badge-success", modification: "badge-info", suppression: "badge-danger" };

  App.registerPage("historique", {
    title: "Historique",
    subtitle: "Journal des actions effectuées dans l'application",
    render: render
  });

  function actionBadgeHtml(action) {
    var label = ACTION_LABELS[action] || action || "—";
    var cls = ACTION_CLS[action] || "badge-muted";
    return '<span class="badge ' + cls + '">' + LM.escapeHtml(label) + '</span>';
  }

  function fmtDateTime(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" }) +
      " à " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  }

  function allEntries() {
    return DB.list("historique").slice().sort(function (a, b) { return (b.ts || "").localeCompare(a.ts || ""); });
  }

  function render(content) {
    var all = allEntries();
    var todayIso = DB.todayISO();
    var weekAgo = new Date();
    weekAgo.setDate(weekAgo.getDate() - 7);
    var weekAgoIso = weekAgo.toISOString();

    var countToday = all.filter(function (e) { return (e.ts || "").indexOf(todayIso) === 0; }).length;
    var countWeek = all.filter(function (e) { return (e.ts || "") >= weekAgoIso; }).length;

    var pageCounts = {};
    all.forEach(function (e) { pageCounts[e.page] = (pageCounts[e.page] || 0) + 1; });
    var pageNames = Object.keys(pageCounts).sort();
    var topPage = pageNames.slice().sort(function (a, b) { return pageCounts[b] - pageCounts[a]; })[0] || "—";

    content.innerHTML =
      '<div class="grid grid-4" style="margin-bottom:22px;">' +
        kpiH("historique", "Entrées enregistrées", DB.fmtNum(all.length)) +
        kpiH("clock", "Aujourd'hui", DB.fmtNum(countToday)) +
        kpiH("calendar", "7 derniers jours", DB.fmtNum(countWeek)) +
        kpiH("trend", "Page la plus active", LM.escapeHtml(topPage)) +
      '</div>' +
      '<div class="card">' +
        '<div class="card-header"><div><h2>Journal d\'activité</h2><p>Ajouts, modifications et suppressions effectués depuis les différentes pages de l\'application.</p></div>' +
          (all.length ? '<button class="btn btn-secondary" id="btnClearHisto">' + LM.icon("trash") + ' Vider l\'historique</button>' : '') +
        '</div>' +
        '<div class="form-row" style="flex-wrap:wrap;">' +
          '<div class="field" style="min-width:220px;flex:2;"><label>Recherche</label><input type="search" id="histSearch" placeholder="Rechercher dans les descriptions…" value="' + LM.escapeHtml(searchQuery) + '" /></div>' +
          '<div class="field"><label>Page</label><select id="histPageFilter"><option value="">Toutes les pages</option>' +
            pageNames.map(function (p) { return '<option value="' + LM.escapeHtml(p) + '"' + (p === pageFilter ? " selected" : "") + '>' + LM.escapeHtml(p) + ' (' + pageCounts[p] + ')</option>'; }).join("") +
          '</select></div>' +
          '<div class="field"><label>Action</label><select id="histActionFilter"><option value="">Toutes</option>' +
            Object.keys(ACTION_LABELS).map(function (k) { return '<option value="' + k + '"' + (k === actionFilter ? " selected" : "") + '>' + ACTION_LABELS[k] + '</option>'; }).join("") +
          '</select></div>' +
          '<div class="field"><label>Du</label><input type="date" id="histDateStart" value="' + dateStart + '" /></div>' +
          '<div class="field"><label>Au</label><input type="date" id="histDateEnd" value="' + dateEnd + '" /></div>' +
          '<div class="field" style="align-self:flex-end;"><button class="btn btn-ghost btn-sm" id="btnResetHistFilters">Réinitialiser</button></div>' +
        '</div>' +
        '<div class="table-wrap" style="margin-top:10px;"><table><thead><tr>' +
          '<th>Date &amp; heure</th><th>Page</th><th>Action</th><th>Description</th><th></th>' +
        '</tr></thead><tbody id="histBody"></tbody></table></div>' +
        '<div class="flex gap-10" style="margin-top:14px;align-items:center;justify-content:flex-end;">' +
          '<button class="btn btn-secondary btn-sm" id="prevHistPage">Précédent</button>' +
          '<span class="text-sm" id="histPageLabel"></span>' +
          '<button class="btn btn-secondary btn-sm" id="nextHistPage">Suivant</button>' +
        '</div>' +
      '</div>';

    renderRows();

    document.getElementById("histSearch").addEventListener("input", function (e) { searchQuery = e.target.value; histPage = 1; renderRows(); });
    document.getElementById("histPageFilter").addEventListener("change", function (e) { pageFilter = e.target.value; histPage = 1; renderRows(); });
    document.getElementById("histActionFilter").addEventListener("change", function (e) { actionFilter = e.target.value; histPage = 1; renderRows(); });
    document.getElementById("histDateStart").addEventListener("change", function (e) { dateStart = e.target.value; histPage = 1; renderRows(); });
    document.getElementById("histDateEnd").addEventListener("change", function (e) { dateEnd = e.target.value; histPage = 1; renderRows(); });
    document.getElementById("btnResetHistFilters").addEventListener("click", function () {
      searchQuery = ""; pageFilter = ""; actionFilter = ""; dateStart = ""; dateEnd = ""; histPage = 1;
      render(content);
    });
    var clearBtn = document.getElementById("btnClearHisto");
    if (clearBtn) {
      clearBtn.addEventListener("click", function () {
        LM.confirmDialog("Vider tout l'historique ? Cette action est irréversible.", function () {
          var data = DB.getData();
          var count = (data.historique || []).length;
          data.historique = [];
          DB.save();
          DB.logHistorique("Historique", "suppression", "Purge de l'historique (" + count + " entrée(s) supprimée(s))");
          render(content);
        });
      });
    }

    function renderRows() {
      var q = DB.normalizeStr(searchQuery);
      var filtered = all.filter(function (e) {
        if (pageFilter && e.page !== pageFilter) return false;
        if (actionFilter && e.action !== actionFilter) return false;
        var day = (e.ts || "").slice(0, 10);
        if (dateStart && day < dateStart) return false;
        if (dateEnd && day > dateEnd) return false;
        if (q) {
          var hay = DB.normalizeStr([e.page, e.description].filter(Boolean).join(" "));
          if (hay.indexOf(q) === -1) return false;
        }
        return true;
      });

      var tbody = document.getElementById("histBody");
      if (!filtered.length) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="5">Aucune entrée ne correspond à ces critères.</td></tr>';
        document.getElementById("histPageLabel").textContent = "";
        document.getElementById("prevHistPage").disabled = true;
        document.getElementById("nextHistPage").disabled = true;
        return;
      }

      var totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
      if (histPage > totalPages) histPage = totalPages;
      if (histPage < 1) histPage = 1;
      var pageRows = filtered.slice((histPage - 1) * PAGE_SIZE, histPage * PAGE_SIZE);

      tbody.innerHTML = pageRows.map(function (e) {
        return '<tr>' +
          '<td class="text-sm text-faint" style="white-space:nowrap;">' + fmtDateTime(e.ts) + '</td>' +
          '<td><span class="chip">' + LM.escapeHtml(e.page || "—") + '</span></td>' +
          '<td>' + actionBadgeHtml(e.action) + '</td>' +
          '<td class="text-sm">' + LM.escapeHtml(e.description || "") + '</td>' +
          '<td class="actions"><button class="btn btn-ghost btn-sm btn-icon" data-delhist="' + e.id + '" title="Supprimer cette entrée">' + LM.icon("trash") + '</button></td>' +
        '</tr>';
      }).join("");

      document.getElementById("histPageLabel").textContent = "Page " + histPage + " / " + totalPages + " — " + filtered.length + " entrée(s)";
      document.getElementById("prevHistPage").disabled = histPage <= 1;
      document.getElementById("nextHistPage").disabled = histPage >= totalPages;

      tbody.querySelectorAll("[data-delhist]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var id = btn.getAttribute("data-delhist");
          LM.confirmDialog("Supprimer cette entrée de l'historique ?", function () {
            DB.remove("historique", id);
            all = allEntries();
            renderRows();
          });
        });
      });
    }

    document.getElementById("prevHistPage").addEventListener("click", function () { if (histPage > 1) { histPage--; renderRows(); } });
    document.getElementById("nextHistPage").addEventListener("click", function () { histPage++; renderRows(); });
  }

  function kpiH(iconName, label, value) {
    return '<div class="kpi"><div class="kpi-label"><span class="kpi-icon">' + LM.icon(iconName) + '</span>' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }
})();