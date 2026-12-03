"use strict";

/*
 * Überstunden-App
 * ----------------
 * Die App arbeitet vollständig lokal:
 * - IndexedDB speichert die Einträge.
 * - navigator.storage.persist() bittet den Browser um persistenten Speicher.
 * - Wenn verfügbar, wird zusätzlich eine automatische JSON-Sicherheitskopie
 *   im privaten Dateisystem der Web-App (OPFS) geschrieben.
 * - PDF und exportierte Backups werden ausschließlich im Browser erzeugt.
 */

const APP_VERSION = 1;
const DB_NAME = "ueberstundenAppDB";
const DB_VERSION = 1;
const ENTRY_STORE = "entries";
const META_STORE = "meta";
const SNAPSHOT_STORE = "snapshots";
const OPFS_BACKUP_NAME = "ueberstunden-autobackup.json";

const CATEGORY_CONFIG = {
    cat1: {
        title: "Zusatz- und Vertretungsunterricht",
        unitLabel: "Unterrichtsstunden",
        totalLabel: "Gesamt Zusatzunterricht",
        mode: "thirds"
    },
    cat2: {
        title: "Überstunden nach d1 (Konferenzen, PK, Gespräch, etc.)",
        unitLabel: "Unterrichtsstunden",
        totalLabel: "Gesamt nach D1",
        mode: "thirds"
    },
    cat3: {
        title: "Zusätzliche Pausenaufsicht",
        unitLabel: "Pausenaufsichten",
        totalLabel: "Gesamt zusätzliche Pausenaufsicht",
        mode: "whole"
    }
};

let db = null;
let eintraege = [];
let angezeigterMonat = currentMonthKey();
let editingId = null;
let manualDateMode = false;

// ---------- DOM-Elemente ----------

const entryForm = document.getElementById("entryForm");
const datumInput = document.getElementById("datum");
const datumManuellInput = document.getElementById("datumManuell");
const datePickerWrap = document.getElementById("datePickerWrap");
const manualDateWrap = document.getElementById("manualDateWrap");
const manualDateButton = document.getElementById("manualDateButton");
const calendarDateButton = document.getElementById("calendarDateButton");
const bezeichnungInput = document.getElementById("bezeichnung");
const kategorieSelect = document.getElementById("kategorie");
const anzahlSelect = document.getElementById("anzahl");
const anzahlLabel = document.getElementById("anzahlLabel");
const speichernButton = document.getElementById("speichernButton");
const bearbeitenAbbrechenButton = document.getElementById("bearbeitenAbbrechenButton");
const formError = document.getElementById("formError");

const monatsUeberschrift = document.getElementById("monatsUeberschrift");
const vorherigerMonatButton = document.getElementById("vorherigerMonat");
const naechsterMonatButton = document.getElementById("naechsterMonat");
const aktuellerMonatButton = document.getElementById("aktuellerMonatButton");

const listeKategorie1 = document.getElementById("listeKategorie1");
const listeKategorie2 = document.getElementById("listeKategorie2");
const listeKategorie3 = document.getElementById("listeKategorie3");
const summeKategorie1 = document.getElementById("summeKategorie1");
const summeKategorie2 = document.getElementById("summeKategorie2");
const summeKategorie3 = document.getElementById("summeKategorie3");

const pdfButton = document.getElementById("pdfButton");
const backupExportButton = document.getElementById("backupExportButton");
const backupImportButton = document.getElementById("backupImportButton");
const backupFileInput = document.getElementById("backupFileInput");
const lokalesBackupWiederherstellenButton = document.getElementById("lokalesBackupWiederherstellenButton");
const storageStatus = document.getElementById("storageStatus");
const backupStatus = document.getElementById("backupStatus");
const toast = document.getElementById("toast");

const listTargets = {
    cat1: listeKategorie1,
    cat2: listeKategorie2,
    cat3: listeKategorie3
};

// ---------- Start ----------

document.addEventListener("DOMContentLoaded", init);

async function init() {
    try {
        db = await openDatabase();
        await migrateLocalStorageIfNeeded();
        eintraege = await getAllEntries();
        eintraege = normalizeEntries(eintraege);

        await tryRestoreFromOpfsIfDatabaseEmpty();
        eintraege = await getAllEntries();
        eintraege = normalizeEntries(eintraege);

        fillAmountOptions();
        monatAnzeigen();
        registerEvents();
        await updateStorageStatus();
        await updateBackupStatus();
        registerServiceWorker();
    } catch (error) {
        console.error(error);
        showFormError("Die App konnte den lokalen Speicher nicht öffnen. Bitte Seite neu laden.");
        storageStatus.textContent = "Lokaler Speicher nicht verfügbar";
    }
}

function registerEvents() {
    entryForm.addEventListener("submit", handleSave);
    kategorieSelect.addEventListener("change", () => fillAmountOptions());

    manualDateButton.addEventListener("click", () => setManualDateMode(true));
    calendarDateButton.addEventListener("click", () => setManualDateMode(false));
    bearbeitenAbbrechenButton.addEventListener("click", cancelEditing);

    vorherigerMonatButton.addEventListener("click", () => {
        angezeigterMonat = shiftMonth(angezeigterMonat, -1);
        monatAnzeigen();
    });

    naechsterMonatButton.addEventListener("click", () => {
        angezeigterMonat = shiftMonth(angezeigterMonat, 1);
        monatAnzeigen();
    });

    aktuellerMonatButton.addEventListener("click", () => {
        angezeigterMonat = currentMonthKey();
        monatAnzeigen();
    });

    pdfButton.addEventListener("click", createMonthlyPdf);
    backupExportButton.addEventListener("click", exportBackup);
    backupImportButton.addEventListener("click", () => backupFileInput.click());
    backupFileInput.addEventListener("change", importBackupFromFile);
    lokalesBackupWiederherstellenButton.addEventListener("click", restoreLatestLocalBackup);
}

// ---------- Eingabe und Bearbeiten ----------

async function handleSave(event) {
    event.preventDefault();
    hideFormError();

    const date = getSelectedDate();
    const description = bezeichnungInput.value.trim();
    const category = kategorieSelect.value;
    const units = Number(anzahlSelect.value);

    const validationMessage = validateEntryInput({ date, description, category, units });
    if (validationMessage) {
        showFormError(validationMessage);
        return;
    }

    try {
        // Vor einer Änderung wird ein lokaler Snapshot des aktuellen Zustands gespeichert.
        await saveSafetySnapshot(editingId ? "before-edit" : "before-add");

        if (editingId) {
            const oldEntry = eintraege.find((entry) => entry.id === editingId);
            if (!oldEntry) {
                showFormError("Der zu bearbeitende Eintrag wurde nicht gefunden.");
                cancelEditing();
                return;
            }

            const updatedEntry = {
                ...oldEntry,
                date,
                month: date.slice(0, 7),
                description,
                category,
                units,
                updatedAt: new Date().toISOString()
            };

            await putEntry(updatedEntry);
            showToast("Änderung gespeichert.");
        } else {
            const now = new Date().toISOString();
            const entry = {
                id: makeId(),
                date,
                month: date.slice(0, 7),
                description,
                category,
                units,
                createdAt: now,
                updatedAt: now
            };

            await putEntry(entry);
            showToast("Eintrag gespeichert.");
        }

        eintraege = normalizeEntries(await getAllEntries());
        angezeigterMonat = date.slice(0, 7);
        await writeAutomaticLocalBackup();
        resetFormAfterSave();
        monatAnzeigen();
        await updateBackupStatus();
    } catch (error) {
        console.error(error);
        showFormError("Der Eintrag konnte nicht gespeichert werden.");
    }
}

function validateEntryInput({ date, description, category, units }) {
    if (!isValidIsoDate(date)) {
        return "Bitte ein gültiges Datum angeben.";
    }

    if (!description) {
        return "Bitte eine Bezeichnung für die Überstunde angeben.";
    }

    if (!CATEGORY_CONFIG[category]) {
        return "Bitte eine gültige Kategorie auswählen.";
    }

    if (!Number.isInteger(units) || units < 1) {
        return "Bitte eine gültige Anzahl auswählen.";
    }

    if ((category === "cat1" || category === "cat2") && units > 30) {
        return "Für diese Kategorie sind höchstens 10,00 Unterrichtsstunden pro Eintrag vorgesehen.";
    }

    if (category === "cat3" && units > 20) {
        return "Für Pausenaufsichten sind höchstens 20 pro Eintrag vorgesehen.";
    }

    return "";
}

function editEntry(id) {
    const entry = eintraege.find((item) => item.id === id);
    if (!entry) {
        return;
    }

    editingId = id;
    setManualDateMode(false);
    datumInput.value = entry.date;
    bezeichnungInput.value = entry.description;
    kategorieSelect.value = entry.category;
    fillAmountOptions(entry.units);

    speichernButton.textContent = "Änderung speichern";
    bearbeitenAbbrechenButton.classList.remove("hidden");
    hideFormError();

    window.scrollTo({ top: 0, behavior: "smooth" });
    bezeichnungInput.focus({ preventScroll: true });
}

function cancelEditing() {
    editingId = null;
    speichernButton.textContent = "Eintrag speichern";
    bearbeitenAbbrechenButton.classList.add("hidden");
    bezeichnungInput.value = "";
    datumInput.value = "";
    datumManuellInput.value = "";
    hideFormError();
    fillAmountOptions();
}

function resetFormAfterSave() {
    editingId = null;
    speichernButton.textContent = "Eintrag speichern";
    bearbeitenAbbrechenButton.classList.add("hidden");
    bezeichnungInput.value = "";
    // Datum, Kategorie und Anzahl bleiben absichtlich stehen, damit mehrere Einträge
    // am selben Tag schneller erfasst werden können.
}

async function deleteEntry(id) {
    const entry = eintraege.find((item) => item.id === id);
    if (!entry) {
        return;
    }

    const confirmed = window.confirm(
        `Eintrag wirklich löschen?\n\n${formatDate(entry.date)} – ${entry.description}`
    );

    if (!confirmed) {
        return;
    }

    try {
        await saveSafetySnapshot("before-delete");
        await deleteEntryFromDb(id);
        eintraege = normalizeEntries(await getAllEntries());
        await writeAutomaticLocalBackup();

        if (editingId === id) {
            cancelEditing();
        }

        monatAnzeigen();
        showToast("Eintrag gelöscht.");
        await updateBackupStatus();
    } catch (error) {
        console.error(error);
        showToast("Löschen ist fehlgeschlagen.");
    }
}

// ---------- Datum ----------

function setManualDateMode(manual) {
    manualDateMode = manual;

    if (manual) {
        const existing = datumInput.value;
        if (existing && isValidIsoDate(existing)) {
            datumManuellInput.value = formatDate(existing);
        }
        datePickerWrap.classList.add("hidden");
        manualDateWrap.classList.remove("hidden");
        datumManuellInput.focus();
    } else {
        const parsed = parseGermanDate(datumManuellInput.value);
        if (parsed) {
            datumInput.value = parsed;
        }
        manualDateWrap.classList.add("hidden");
        datePickerWrap.classList.remove("hidden");
    }
}

function getSelectedDate() {
    if (manualDateMode) {
        return parseGermanDate(datumManuellInput.value) || "";
    }
    return datumInput.value;
}

function parseGermanDate(value) {
    const match = String(value).trim().match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})$/);
    if (!match) {
        return "";
    }

    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);
    const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

    return isValidIsoDate(iso) ? iso : "";
}

function isValidIsoDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }

    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

// ---------- Mengen / Drittelstunden ----------

function fillAmountOptions(selectedUnits = null) {
    const category = kategorieSelect.value;
    const config = CATEGORY_CONFIG[category];
    anzahlSelect.innerHTML = "";
    anzahlLabel.textContent = config.unitLabel;

    const max = config.mode === "thirds" ? 30 : 20;

    for (let units = 1; units <= max; units += 1) {
        const option = document.createElement("option");
        option.value = String(units);
        option.textContent = config.mode === "thirds" ? formatThirds(units) : String(units);
        anzahlSelect.appendChild(option);
    }

    if (selectedUnits && selectedUnits >= 1 && selectedUnits <= max) {
        anzahlSelect.value = String(selectedUnits);
    }
}

function formatThirds(units) {
    return (Number(units) / 3).toFixed(2).replace(".", ",");
}

function formatUnits(entry) {
    const config = CATEGORY_CONFIG[entry.category];
    return config.mode === "thirds" ? formatThirds(entry.units) : String(entry.units);
}

// ---------- Monatsansicht ----------

function monatAnzeigen() {
    monatsUeberschrift.textContent = monthName(angezeigterMonat);

    for (const body of Object.values(listTargets)) {
        body.innerHTML = "";
    }

    const monthEntries = eintraege
        .filter((entry) => entry.month === angezeigterMonat)
        .sort(compareEntries);

    for (const category of Object.keys(CATEGORY_CONFIG)) {
        const categoryEntries = monthEntries.filter((entry) => entry.category === category);
        const target = listTargets[category];

        if (categoryEntries.length === 0) {
            const row = document.createElement("tr");
            row.className = "empty-row";
            const cell = document.createElement("td");
            cell.colSpan = 4;
            cell.textContent = "Keine Einträge in diesem Monat.";
            row.appendChild(cell);
            target.appendChild(row);
            continue;
        }

        for (const entry of categoryEntries) {
            target.appendChild(createEntryRow(entry));
        }
    }

    summeKategorie1.textContent = calculateCategoryTotal("cat1", angezeigterMonat);
    summeKategorie2.textContent = calculateCategoryTotal("cat2", angezeigterMonat);
    summeKategorie3.textContent = calculateCategoryTotal("cat3", angezeigterMonat);
}

function createEntryRow(entry) {
    const row = document.createElement("tr");

    const dateCell = document.createElement("td");
    dateCell.textContent = formatDate(entry.date);

    const descriptionCell = document.createElement("td");
    descriptionCell.textContent = entry.description;

    const unitsCell = document.createElement("td");
    unitsCell.className = "numeric";
    unitsCell.textContent = formatUnits(entry);

    const actionsCell = document.createElement("td");
    actionsCell.className = "actions";

    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.className = "button button-secondary table-action";
    editButton.textContent = "Bearbeiten";
    editButton.addEventListener("click", () => editEntry(entry.id));

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "button button-danger table-action";
    deleteButton.textContent = "Löschen";
    deleteButton.addEventListener("click", () => deleteEntry(entry.id));

    actionsCell.append(editButton, deleteButton);
    row.append(dateCell, descriptionCell, unitsCell, actionsCell);
    return row;
}

function calculateCategoryTotal(category, month) {
    const config = CATEGORY_CONFIG[category];
    const totalUnits = eintraege
        .filter((entry) => entry.month === month && entry.category === category)
        .reduce((sum, entry) => sum + Number(entry.units), 0);

    return config.mode === "thirds" ? formatThirds(totalUnits) : String(totalUnits);
}

function compareEntries(a, b) {
    if (a.date !== b.date) {
        return a.date.localeCompare(b.date);
    }
    return (a.createdAt || "").localeCompare(b.createdAt || "");
}

function currentMonthKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function shiftMonth(monthKey, direction) {
    const [year, month] = monthKey.split("-").map(Number);
    const date = new Date(year, month - 1 + direction, 1);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function monthName(monthKey) {
    const [year, month] = monthKey.split("-").map(Number);
    const names = [
        "Januar", "Februar", "März", "April", "Mai", "Juni",
        "Juli", "August", "September", "Oktober", "November", "Dezember"
    ];
    return `${names[month - 1]} ${year}`;
}

function formatDate(isoDate) {
    const [year, month, day] = isoDate.split("-");
    return `${day}.${month}.${year}`;
}

// ---------- IndexedDB ----------

function openDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = () => {
            const database = request.result;

            if (!database.objectStoreNames.contains(ENTRY_STORE)) {
                const entryStore = database.createObjectStore(ENTRY_STORE, { keyPath: "id" });
                entryStore.createIndex("month", "month", { unique: false });
                entryStore.createIndex("category", "category", { unique: false });
            }

            if (!database.objectStoreNames.contains(META_STORE)) {
                database.createObjectStore(META_STORE, { keyPath: "key" });
            }

            if (!database.objectStoreNames.contains(SNAPSHOT_STORE)) {
                database.createObjectStore(SNAPSHOT_STORE, { keyPath: "id", autoIncrement: true });
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function runRequest(storeName, mode, action) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const store = transaction.objectStore(storeName);
        let request;

        try {
            request = action(store);
        } catch (error) {
            reject(error);
            return;
        }

        transaction.oncomplete = () => resolve(request ? request.result : undefined);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error || new Error("IndexedDB-Transaktion abgebrochen"));
    });
}

function getAllEntries() {
    return runRequest(ENTRY_STORE, "readonly", (store) => store.getAll());
}

function putEntry(entry) {
    return runRequest(ENTRY_STORE, "readwrite", (store) => store.put(entry));
}

function deleteEntryFromDb(id) {
    return runRequest(ENTRY_STORE, "readwrite", (store) => store.delete(id));
}

function clearEntries() {
    return runRequest(ENTRY_STORE, "readwrite", (store) => store.clear());
}

async function replaceAllEntries(entries) {
    await new Promise((resolve, reject) => {
        const transaction = db.transaction(ENTRY_STORE, "readwrite");
        const store = transaction.objectStore(ENTRY_STORE);
        store.clear();
        for (const entry of entries) {
            store.put(entry);
        }
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error || new Error("Import abgebrochen"));
    });
}

function getMeta(key) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(META_STORE, "readonly");
        const request = transaction.objectStore(META_STORE).get(key);
        request.onsuccess = () => resolve(request.result ? request.result.value : undefined);
        request.onerror = () => reject(request.error);
    });
}

function setMeta(key, value) {
    return runRequest(META_STORE, "readwrite", (store) => store.put({ key, value }));
}

// ---------- Migration aus dem bisherigen Prototyp ----------

async function migrateLocalStorageIfNeeded() {
    const alreadyMigrated = await getMeta("localStorageMigrated");
    if (alreadyMigrated) {
        return;
    }

    const raw = localStorage.getItem("eintraege");
    if (!raw) {
        await setMeta("localStorageMigrated", true);
        return;
    }

    try {
        const oldEntries = JSON.parse(raw);
        if (!Array.isArray(oldEntries) || oldEntries.length === 0) {
            await setMeta("localStorageMigrated", true);
            return;
        }

        const existing = normalizeEntries(await getAllEntries());
        const migrated = oldEntries
            .map(normalizeLegacyEntry)
            .filter(Boolean);

        const keys = new Set(existing.map(entryFingerprint));
        const merged = [...existing];

        for (const entry of migrated) {
            const fingerprint = entryFingerprint(entry);
            if (!keys.has(fingerprint)) {
                merged.push(entry);
                keys.add(fingerprint);
            }
        }

        await replaceAllEntries(merged);
        await setMeta("localStorageMigrated", true);
    } catch (error) {
        console.warn("Alte localStorage-Daten konnten nicht migriert werden:", error);
        // Bei einem Fehler wird nicht gelöscht. So bleibt der alte Speicher unangetastet.
    }
}

function normalizeLegacyEntry(oldEntry) {
    const date = oldEntry.date || oldEntry.datum;
    const categoryMap = { "1": "cat1", "2": "cat2", cat1: "cat1", cat2: "cat2", cat3: "cat3" };
    const category = categoryMap[oldEntry.category || oldEntry.kategorie];
    const units = Number(oldEntry.units ?? oldEntry.anzahl);
    const description = String(oldEntry.description ?? oldEntry.bezeichnung ?? "").trim();

    if (!isValidIsoDate(date) || !category || !Number.isInteger(units) || units < 1 || !description) {
        return null;
    }

    const now = new Date().toISOString();
    return {
        id: oldEntry.id || makeId(),
        date,
        month: date.slice(0, 7),
        description,
        category,
        units,
        createdAt: oldEntry.createdAt || now,
        updatedAt: oldEntry.updatedAt || now
    };
}

function normalizeEntries(entries) {
    return entries
        .map((entry) => normalizeLegacyEntry(entry))
        .filter(Boolean);
}

function entryFingerprint(entry) {
    return [entry.date, entry.category, entry.description, entry.units].join("|");
}

// ---------- Persistenter Speicher und automatische lokale Sicherung ----------

async function updateStorageStatus() {
    if (!navigator.storage) {
        storageStatus.textContent = "Lokaler Speicher aktiv";
        return;
    }

    try {
        let persistent = false;
        if (navigator.storage.persisted) {
            persistent = await navigator.storage.persisted();
        }

        if (!persistent && navigator.storage.persist) {
            persistent = await navigator.storage.persist();
        }

        storageStatus.textContent = persistent
            ? "Lokaler Speicher: dauerhaft geschützt"
            : "Lokaler Speicher: Standardmodus – Backup empfohlen";
    } catch (error) {
        console.warn(error);
        storageStatus.textContent = "Lokaler Speicher aktiv – Backup empfohlen";
    }
}

async function writeAutomaticLocalBackup() {
    if (!navigator.storage || !navigator.storage.getDirectory) {
        return false;
    }

    try {
        const root = await navigator.storage.getDirectory();
        const fileHandle = await root.getFileHandle(OPFS_BACKUP_NAME, { create: true });
        const writable = await fileHandle.createWritable();
        const payload = buildBackupPayload(eintraege, "automatic-local");
        await writable.write(JSON.stringify(payload, null, 2));
        await writable.close();
        await setMeta("lastAutomaticBackup", payload.exportedAt);
        return true;
    } catch (error) {
        console.warn("Automatische lokale Sicherung nicht verfügbar:", error);
        return false;
    }
}

async function readAutomaticLocalBackup() {
    if (!navigator.storage || !navigator.storage.getDirectory) {
        return null;
    }

    try {
        const root = await navigator.storage.getDirectory();
        const fileHandle = await root.getFileHandle(OPFS_BACKUP_NAME);
        const file = await fileHandle.getFile();
        const text = await file.text();
        const payload = JSON.parse(text);
        return validateBackupPayload(payload);
    } catch (error) {
        return null;
    }
}

async function tryRestoreFromOpfsIfDatabaseEmpty() {
    const current = await getAllEntries();
    if (current.length > 0) {
        return;
    }

    const backup = await readAutomaticLocalBackup();
    if (!backup || backup.entries.length === 0) {
        return;
    }

    await replaceAllEntries(backup.entries);
    showToast("Lokale Sicherheitskopie wurde wiederhergestellt.");
}

async function updateBackupStatus() {
    const last = await getMeta("lastAutomaticBackup");
    const opfsAvailable = Boolean(navigator.storage && navigator.storage.getDirectory);

    if (!opfsAvailable) {
        backupStatus.textContent = "Automatische private Sicherheitskopie wird von diesem Browser nicht unterstützt.";
        lokalesBackupWiederherstellenButton.disabled = true;
        return;
    }

    lokalesBackupWiederherstellenButton.disabled = false;
    backupStatus.textContent = last
        ? `Automatische lokale Sicherung: ${formatTimestamp(last)}`
        : "Automatische lokale Sicherung: bereit; wird nach der nächsten Änderung angelegt.";
}

async function saveSafetySnapshot(reason) {
    const snapshot = {
        createdAt: new Date().toISOString(),
        reason,
        entries: structuredCloneSafe(eintraege)
    };

    await runRequest(SNAPSHOT_STORE, "readwrite", (store) => store.add(snapshot));
    await trimSnapshots(20);
}

async function trimSnapshots(maxCount) {
    const snapshots = await runRequest(SNAPSHOT_STORE, "readonly", (store) => store.getAll());
    if (!snapshots || snapshots.length <= maxCount) {
        return;
    }

    snapshots.sort((a, b) => a.id - b.id);
    const excess = snapshots.slice(0, snapshots.length - maxCount);

    await new Promise((resolve, reject) => {
        const transaction = db.transaction(SNAPSHOT_STORE, "readwrite");
        const store = transaction.objectStore(SNAPSHOT_STORE);
        for (const snapshot of excess) {
            store.delete(snapshot.id);
        }
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
    });
}

async function restoreLatestLocalBackup() {
    const automatic = await readAutomaticLocalBackup();
    if (!automatic) {
        showToast("Es wurde keine lokale Sicherheitskopie gefunden.");
        return;
    }

    const confirmed = window.confirm(
        `Lokale Sicherung vom ${formatTimestamp(automatic.exportedAt)} wiederherstellen?\n\n` +
        "Der aktuelle Datenbestand wird dabei ersetzt."
    );

    if (!confirmed) {
        return;
    }

    try {
        await saveSafetySnapshot("before-opfs-restore");
        await replaceAllEntries(automatic.entries);
        eintraege = normalizeEntries(await getAllEntries());
        monatAnzeigen();
        showToast("Lokale Sicherung wiederhergestellt.");
    } catch (error) {
        console.error(error);
        showToast("Wiederherstellung ist fehlgeschlagen.");
    }
}

// ---------- JSON-Backup ----------

function buildBackupPayload(entries, source = "manual-export") {
    return {
        app: "Überstunden",
        schemaVersion: APP_VERSION,
        source,
        exportedAt: new Date().toISOString(),
        entries: structuredCloneSafe(entries)
    };
}

function exportBackup() {
    const payload = buildBackupPayload(eintraege);
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const filename = `Überstunden Backup ${new Date().toISOString().slice(0, 10)}.json`;
    downloadBlob(blob, filename);
    showToast("Backup-Datei erstellt.");
}

async function importBackupFromFile(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";

    if (!file) {
        return;
    }

    try {
        const text = await file.text();
        const payload = validateBackupPayload(JSON.parse(text));

        const confirmed = window.confirm(
            `Backup mit ${payload.entries.length} Einträgen importieren?\n\n` +
            "Der aktuelle Datenbestand wird ersetzt."
        );

        if (!confirmed) {
            return;
        }

        await saveSafetySnapshot("before-import");
        await replaceAllEntries(payload.entries);
        eintraege = normalizeEntries(await getAllEntries());
        await writeAutomaticLocalBackup();
        monatAnzeigen();
        showToast("Backup erfolgreich importiert.");
        await updateBackupStatus();
    } catch (error) {
        console.error(error);
        showToast("Die ausgewählte Datei ist kein gültiges Backup dieser App.");
    }
}

function validateBackupPayload(payload) {
    if (!payload || !Array.isArray(payload.entries)) {
        throw new Error("Ungültiges Backup-Format");
    }

    const normalized = normalizeEntries(payload.entries);
    if (normalized.length !== payload.entries.length) {
        throw new Error("Backup enthält ungültige Einträge");
    }

    return {
        ...payload,
        exportedAt: payload.exportedAt || new Date().toISOString(),
        entries: normalized
    };
}

// ---------- PDF: eine DIN-A4-Seite, vollständig lokal ----------

function createMonthlyPdf() {
    const monthEntries = eintraege
        .filter((entry) => entry.month === angezeigterMonat)
        .sort(compareEntries);

    if (monthEntries.length === 0) {
        showToast("Für diesen Monat gibt es noch keine Einträge.");
        return;
    }

    try {
        const pdfBytes = buildOnePagePdf(angezeigterMonat, monthEntries);
        const blob = new Blob([pdfBytes], { type: "application/pdf" });
        downloadBlob(blob, `Überstunden ${monthName(angezeigterMonat)}.pdf`);
        showToast("PDF wurde erstellt.");
    } catch (error) {
        console.error(error);
        showToast(error.message || "PDF konnte nicht erstellt werden.");
    }
}

function buildOnePagePdf(monthKey, monthEntries) {
    const PAGE_W = 595.28;
    const PAGE_H = 841.89;
    const MARGIN = 28;
    const CONTENT_W = PAGE_W - MARGIN * 2;
    const DATE_W = 74;
    const AMOUNT_W = 92;
    const DESC_W = CONTENT_W - DATE_W - AMOUNT_W;

    const sections = Object.keys(CATEGORY_CONFIG).map((category) => ({
        category,
        config: CATEGORY_CONFIG[category],
        entries: monthEntries.filter((entry) => entry.category === category)
    }));

    let fontSize = 8.5;
    let lineHeight = 10.5;
    let rowPadding = 2.6;
    const minFontSize = 4.5;

    let layout;
    while (true) {
        layout = calculatePdfLayout(sections, {
            fontSize,
            lineHeight,
            rowPadding,
            descWidth: DESC_W
        });

        if (layout.totalHeight <= 708 || fontSize <= minFontSize) {
            break;
        }

        fontSize -= 0.5;
        lineHeight = Math.max(5.5, lineHeight - 0.55);
        rowPadding = Math.max(1.2, rowPadding - 0.2);
    }

    if (layout.totalHeight > 716) {
        throw new Error(
            "Dieser Monat enthält zu viele bzw. zu lange Einträge für eine lesbare DIN-A4-Seite. " +
            "Bitte einzelne Bezeichnungen etwas kürzen."
        );
    }

    const commands = [];
    const text = (value, x, yTop, size = fontSize, bold = false) => {
        commands.push(pdfTextCommand(value, x, PAGE_H - yTop, size, bold));
    };
    const line = (x1, y1Top, x2, y2Top, width = 0.5) => {
        commands.push(`${formatPdfNumber(width)} w ${formatPdfNumber(x1)} ${formatPdfNumber(PAGE_H - y1Top)} m ${formatPdfNumber(x2)} ${formatPdfNumber(PAGE_H - y2Top)} l S\n`);
    };
    const rect = (x, yTop, width, height, lineWidth = 0.5) => {
        commands.push(`${formatPdfNumber(lineWidth)} w ${formatPdfNumber(x)} ${formatPdfNumber(PAGE_H - yTop - height)} ${formatPdfNumber(width)} ${formatPdfNumber(height)} re S\n`);
    };

    // Kopfbereich
    let y = 31;
    text("Überstunden", MARGIN, y, 14, true);
    text(monthName(monthKey), PAGE_W - MARGIN - 120, y, 11, true);
    y += 22;

    text("Name:", MARGIN, y, 9.5, false);
    line(MARGIN + 34, y + 2, MARGIN + 280, y + 2, 0.55);
    y += 22;

    for (const section of sections) {
        const { category, config, entries } = section;
        text(config.title, MARGIN, y, fontSize + 1.2, true);
        y += lineHeight + 2;

        // Tabellenkopf
        const headerH = lineHeight + rowPadding * 2;
        rect(MARGIN, y, CONTENT_W, headerH, 0.6);
        line(MARGIN + DATE_W, y, MARGIN + DATE_W, y + headerH, 0.4);
        line(MARGIN + DATE_W + DESC_W, y, MARGIN + DATE_W + DESC_W, y + headerH, 0.4);

        text("Datum", MARGIN + 4, y + rowPadding + lineHeight * 0.78, fontSize, true);
        text("Bezeichnung", MARGIN + DATE_W + 4, y + rowPadding + lineHeight * 0.78, fontSize, true);
        text(config.mode === "thirds" ? "Unterrichtsstunden" : "Pausenaufsichten",
            MARGIN + DATE_W + DESC_W + 4,
            y + rowPadding + lineHeight * 0.78,
            Math.max(fontSize - 0.3, 4.2),
            true);
        y += headerH;

        const rows = entries.length ? entries : [null];
        for (const entry of rows) {
            const description = entry ? entry.description : "–";
            const wrapped = wrapPdfText(description, DESC_W - 8, fontSize);
            const rowH = Math.max(lineHeight + rowPadding * 2, wrapped.length * lineHeight + rowPadding * 2);

            rect(MARGIN, y, CONTENT_W, rowH, 0.4);
            line(MARGIN + DATE_W, y, MARGIN + DATE_W, y + rowH, 0.35);
            line(MARGIN + DATE_W + DESC_W, y, MARGIN + DATE_W + DESC_W, y + rowH, 0.35);

            if (entry) {
                text(formatDate(entry.date), MARGIN + 4, y + rowPadding + lineHeight * 0.78, fontSize, false);
                wrapped.forEach((lineText, index) => {
                    text(lineText, MARGIN + DATE_W + 4,
                        y + rowPadding + lineHeight * 0.78 + index * lineHeight,
                        fontSize, false);
                });
                text(formatUnits(entry), MARGIN + DATE_W + DESC_W + 4,
                    y + rowPadding + lineHeight * 0.78, fontSize, false);
            } else {
                text("–", MARGIN + DATE_W + 4, y + rowPadding + lineHeight * 0.78, fontSize, false);
            }

            y += rowH;
        }

        y += 3;
        const total = calculateCategoryTotal(category, monthKey);
        text(`${config.totalLabel}: ${total}`, PAGE_W - MARGIN - 210, y + lineHeight * 0.75, fontSize + 0.4, true);
        y += lineHeight + 9;
    }

    const stream = commands.join("");
    return assemblePdf(stream, PAGE_W, PAGE_H);
}

function calculatePdfLayout(sections, options) {
    const { fontSize, lineHeight, rowPadding, descWidth } = options;
    let totalHeight = 0;

    for (const section of sections) {
        totalHeight += lineHeight + 2; // Kategorietitel
        totalHeight += lineHeight + rowPadding * 2; // Tabellenkopf

        const entries = section.entries.length ? section.entries : [null];
        for (const entry of entries) {
            const description = entry ? entry.description : "–";
            const lines = wrapPdfText(description, descWidth - 8, fontSize).length;
            totalHeight += Math.max(lineHeight + rowPadding * 2, lines * lineHeight + rowPadding * 2);
        }

        totalHeight += 3 + lineHeight + 9; // Summe + Abstand
    }

    return { totalHeight };
}

function wrapPdfText(text, maxWidth, fontSize) {
    const clean = String(text).replace(/\s+/g, " ").trim();
    if (!clean) {
        return [""];
    }

    const words = clean.split(" ");
    const lines = [];
    let current = "";

    for (const word of words) {
        const candidate = current ? `${current} ${word}` : word;
        if (estimatePdfTextWidth(candidate, fontSize) <= maxWidth) {
            current = candidate;
            continue;
        }

        if (current) {
            lines.push(current);
            current = "";
        }

        // Sehr lange Einzelwörter werden notfalls zeichenweise getrennt.
        if (estimatePdfTextWidth(word, fontSize) > maxWidth) {
            let chunk = "";
            for (const char of word) {
                const next = chunk + char;
                if (estimatePdfTextWidth(next, fontSize) > maxWidth && chunk) {
                    lines.push(chunk);
                    chunk = char;
                } else {
                    chunk = next;
                }
            }
            current = chunk;
        } else {
            current = word;
        }
    }

    if (current) {
        lines.push(current);
    }

    return lines;
}

function estimatePdfTextWidth(text, fontSize) {
    // Näherungswert für Helvetica; für Tabellenlayout ausreichend konservativ.
    return String(text).length * fontSize * 0.51;
}

function pdfTextCommand(value, x, y, size, bold) {
    const font = bold ? "F2" : "F1";
    const hex = winAnsiHex(value);
    return `BT /${font} ${formatPdfNumber(size)} Tf 1 0 0 1 ${formatPdfNumber(x)} ${formatPdfNumber(y)} Tm <${hex}> Tj ET\n`;
}

function winAnsiHex(value) {
    const replacements = {
        "–": "-",
        "—": "-",
        "„": '"',
        "“": '"',
        "”": '"',
        "’": "'",
        "…": "...",
        "→": ">",
        "←": "<"
    };

    let result = "";
    for (const originalChar of String(value)) {
        const replacement = replacements[originalChar] ?? originalChar;
        for (const char of replacement) {
            let code = char.charCodeAt(0);
            // Für die deutschen Standardzeichen reicht WinAnsi/Latin-1.
            if (code > 255) {
                code = 63; // ?
            }
            result += code.toString(16).padStart(2, "0").toUpperCase();
        }
    }
    return result;
}

function assemblePdf(contentStream, pageWidth, pageHeight) {
    const objects = [];
    objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    objects[2] = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";
    objects[3] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${formatPdfNumber(pageWidth)} ${formatPdfNumber(pageHeight)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`;
    objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
    objects[5] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
    objects[6] = `<< /Length ${byteLengthBinary(contentStream)} >>\nstream\n${contentStream}endstream`;

    let pdf = "%PDF-1.4\n%âãÏÓ\n";
    const offsets = [0];

    for (let i = 1; i < objects.length; i += 1) {
        offsets[i] = byteLengthBinary(pdf);
        pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`;
    }

    const xrefOffset = byteLengthBinary(pdf);
    pdf += `xref\n0 ${objects.length}\n`;
    pdf += "0000000000 65535 f \n";

    for (let i = 1; i < objects.length; i += 1) {
        pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    }

    pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

    const bytes = new Uint8Array(pdf.length);
    for (let i = 0; i < pdf.length; i += 1) {
        bytes[i] = pdf.charCodeAt(i) & 0xff;
    }
    return bytes;
}

function byteLengthBinary(value) {
    return value.length;
}

function formatPdfNumber(value) {
    return Number(value).toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}

// ---------- Hilfsfunktionen ----------

function makeId() {
    if (crypto && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    return `entry-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function structuredCloneSafe(value) {
    if (typeof structuredClone === "function") {
        return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
}

function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showFormError(message) {
    formError.textContent = message;
    formError.classList.remove("hidden");
}

function hideFormError() {
    formError.textContent = "";
    formError.classList.add("hidden");
}

let toastTimer = null;
function showToast(message) {
    toast.textContent = message;
    toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add("hidden"), 2800);
}

function formatTimestamp(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
        return "unbekannt";
    }
    return new Intl.DateTimeFormat("de-DE", {
        dateStyle: "short",
        timeStyle: "short"
    }).format(date);
}

function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) {
        return;
    }

    if (!window.isSecureContext && location.hostname !== "localhost") {
        return;
    }

    navigator.serviceWorker.register("./sw.js").catch((error) => {
        console.warn("Service Worker konnte nicht registriert werden:", error);
    });
}
