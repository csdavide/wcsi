'use strict';

const DB_NAME = 'TLSChainInspectorDB';
const DB_VERSION = 1;
const STORE_NAME = 'history';

let db;
let currentResult = null;
let selectedHistoryId = null;

function openDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = event => {
            const database = event.target.result;

            if (!database.objectStoreNames.contains(STORE_NAME)) {
                const store = database.createObjectStore(STORE_NAME, {
                    keyPath: 'id',
                    autoIncrement: true
                });

                store.createIndex('analyzedAt', 'analyzedAt', { unique: false });
                store.createIndex('host', 'host', { unique: false });
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function store(mode = 'readonly') {
    return db.transaction(STORE_NAME, mode).objectStore(STORE_NAME);
}

function saveHistory(result) {
    return new Promise((resolve, reject) => {
        const record = {
            analyzedAt: result.analyzedAt || new Date().toISOString(),
            host: result.host || 'Certificati caricati',
            port: result.port || null,
            type: result.type || 'remote',
            authorized: result.authorized,
            authorizationError: result.authorizationError || null,
            protocol: result.protocol || null,
            cipher: result.cipher || null,
            certificateCount: (result.certificates || []).length,
            certificates: result.certificates || []
        };

        const request = store('readwrite').add(record);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function getAllHistory() {
    return new Promise((resolve, reject) => {
        const request = store().getAll();

        request.onsuccess = () => {
            resolve(request.result.sort((a, b) =>
                new Date(b.analyzedAt) - new Date(a.analyzedAt)
            ));
        };

        request.onerror = () => reject(request.error);
    });
}

function getHistoryById(id) {
    return new Promise((resolve, reject) => {
        const request = store().get(Number(id));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function deleteHistory(id) {
    return new Promise((resolve, reject) => {
        const request = store('readwrite').delete(Number(id));
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error);
    });
}

function clearHistoryDB() {
    return new Promise((resolve, reject) => {
        const request = store('readwrite').clear();
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error);
    });
}

/* NAVIGAZIONE */

const tabs = document.querySelectorAll('.tab');
const panels = document.querySelectorAll('.panel');

function activateTab(name) {
    tabs.forEach(tab => {
        tab.classList.toggle('active', tab.dataset.tab === name);
    });

    panels.forEach(panel => {
        panel.classList.toggle('active', panel.id === name);
    });

    if (name === 'history') renderHistory();
}

tabs.forEach(tab => {
    tab.addEventListener('click', () => activateTab(tab.dataset.tab));
});

/* UTILITY */

const loading = document.getElementById('loading');
const errorBox = document.getElementById('errorBox');
const results = document.getElementById('results');

function setLoading(value) {
    loading.classList.toggle('hidden', !value);
}

function showError(message) {
    errorBox.textContent = message;
    errorBox.classList.remove('hidden');
}

function clearError() {
    errorBox.textContent = '';
    errorBox.classList.add('hidden');
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#039;'
    })[char]);
}

function formatDate(value) {
    if (!value) return '-';

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return '-';

    return new Intl.DateTimeFormat('it-IT', {
        dateStyle: 'short',
        timeStyle: 'medium'
    }).format(date);
}

function downloadFile(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download = filename;
    link.click();

    URL.revokeObjectURL(url);
}

/* ANALISI */

async function runAnalysis(url, options = {}) {
    clearError();
    setLoading(true);
    results.classList.add('hidden');

    try {
        const response = await fetch(url, options);
        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Errore durante l’analisi');
        }

        currentResult = data;

        try {
            await saveHistory(data);
            await renderHistory();
        } catch (storageError) {
            console.error('Errore IndexedDB:', storageError);
            showError('Analisi completata, ma salvataggio cronologia non riuscito: ' +
                storageError.message);
        }

        renderResult(data);
    } catch (error) {
        showError(error.message);
    } finally {
        setLoading(false);
    }
}

document.getElementById('remoteForm').addEventListener('submit', event => {
    event.preventDefault();

    const host = document.getElementById('host').value.trim();
    const port = document.getElementById('port').value || '443';

    if (!host) return;

    runAnalysis('/api/analyze?host=' + encodeURIComponent(host) +
        '&port=' + encodeURIComponent(port));
});

document.getElementById('analyzePem').addEventListener('click', () => {
    const pem = document.getElementById('pemInput').value;

    runAnalysis('/api/analyze-pem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pem })
    });
});

document.getElementById('fileInput').addEventListener('change', event => {
    const files = [...event.target.files];

    document.getElementById('selectedFiles').textContent =
        files.length ? files.map(file => file.name).join(', ') :
            'Nessun file selezionato';
});

document.getElementById('analyzeFiles').addEventListener('click', async () => {
    clearError();

    const files = [...document.getElementById('fileInput').files];

    if (!files.length) {
        showError('Seleziona almeno un file');
        return;
    }

    try {
        const contents = await Promise.all(files.map(file => file.text()));

        await runAnalysis('/api/analyze-pem', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pem: contents.join('\n') })
        });
    } catch (error) {
        showError('Errore lettura file: ' + error.message);
    }
});

/* CLASSIFICAZIONE CERTIFICATI */

function classifyCertificate(cert, certificates) {
    // La classificazione usa Basic Constraints, Subject e Issuer.
    // Una CA che emette se stessa è una Root CA.
    // Una CA emessa da un'altra CA è Intermediate CA.
    // Un certificato non CA è un Server certificate.

    if (cert.isCA === false) {
        return {
            role: 'server',
            label: 'Server certificate',
            icon: 'shield',
            description: 'Certificato endpoint / server'
        };
    }

    if (cert.isCA === true) {
        const selfSigned =
            cert.subject === cert.issuer;

        if (selfSigned) {
            return {
                role: 'root',
                label: 'Root CA',
                icon: 'crown',
                description: 'Certification Authority radice'
            };
        }

        return {
            role: 'intermediate',
            label: 'Intermediate CA',
            icon: 'chain',
            description: 'Certification Authority intermedia'
        };
    }

    // Fallback per certificati senza Basic Constraints.
    const isIssuer = certificates.some(other =>
        other !== cert && other.issuer === cert.subject
    );

    if (isIssuer) {
        return {
            role: 'intermediate',
            label: 'Intermediate CA',
            icon: 'chain',
            description: 'Possibile CA intermedia'
        };
    }

    return {
        role: 'unknown',
        label: 'Ruolo non determinato',
        icon: 'certificate',
        description: 'Basic Constraints non disponibili'
    };
}

/* ICONE SVG */

const ICONS = {
    crown: `
        <svg viewBox="0 0 24 24" fill="none"
            stroke="currentColor" stroke-width="1.8"
            stroke-linecap="round" stroke-linejoin="round"
            aria-hidden="true">
            <path d="m2 8 5 4 5-7 5 7 5-4-2 12H4L2 8Z"/>
            <path d="M4 16h16"/>
            <circle cx="2" cy="7" r="1"/>
            <circle cx="12" cy="4" r="1"/>
            <circle cx="22" cy="7" r="1"/>
        </svg>`,

    chain: `
        <svg viewBox="0 0 24 24" fill="none"
            stroke="currentColor" stroke-width="2"
            stroke-linecap="round" stroke-linejoin="round"
            aria-hidden="true">
            <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
            <path d="M14 11a5 5 0 0 0-7.07 0l-3 3A5 5 0 0 0 11 21.07l1.71-1.71"/>
        </svg>`,

    shield: `
        <svg viewBox="0 0 24 24" fill="none"
            stroke="currentColor" stroke-width="1.8"
            stroke-linecap="round" stroke-linejoin="round"
            aria-hidden="true">
            <path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/>
            <path d="m9 12 2 2 4-4"/>
        </svg>`,

    certificate: `
        <svg viewBox="0 0 24 24" fill="none"
            stroke="currentColor" stroke-width="1.8"
            stroke-linecap="round" stroke-linejoin="round"
            aria-hidden="true">
            <rect x="4" y="3" width="16" height="18" rx="2"/>
            <path d="M8 8h8M8 12h8"/>
            <circle cx="12" cy="17" r="2"/>
        </svg>`
};

/* RENDER CERTIFICATI */

function detail(label, value) {
    return `
        <div>
            <span class="detail-label">${escapeHtml(label)}</span>
            <div class="detail-value">${escapeHtml(value || '-')}</div>
        </div>`;
}

function renderCertificates(container, certificates) {
    container.innerHTML = '';

    (certificates || []).forEach((cert, index) => {
        const card = document.createElement('article');
        card.className = 'certificate-card';

        const warning = cert.expired || cert.notYetValid;
        const classification = classifyCertificate(cert, certificates);

        const dnsTags = (cert.dns || []).map(dns =>
            `<span class="san-tag">${escapeHtml(dns)}</span>`
        ).join('');

        const ipTags = (cert.ips || []).map(ip =>
            `<span class="san-tag ip-tag">${escapeHtml(ip)}</span>`
        ).join('');

        card.innerHTML = `
            <div class="cert-header">

                <h3>
                    <span class="cert-index">#${index + 1}</span>
                    ${escapeHtml(cert.commonName || 'Certificato senza CN')}
                </h3>

                <span class="cert-role ${classification.role}"
                    title="${escapeHtml(classification.description)}">

                    ${ICONS[classification.icon]}

                    ${escapeHtml(classification.label)}
                </span>

                <span class="cert-badge ${warning ? 'warning' : ''}">
                    ${cert.expired
                        ? 'Scaduto'
                        : cert.notYetValid
                            ? 'Non ancora valido'
                            : 'Validità OK'}
                </span>
            </div>

            <div class="cert-grid">
                ${detail('Subject', cert.subject)}
                ${detail('Issuer', cert.issuer)}
                ${detail('Valido dal', cert.validFrom)}
                ${detail('Valido fino al', cert.validTo)}
                ${detail('Serial number', cert.serialNumber)}
                ${detail('Fingerprint SHA-1', cert.fingerprint)}
                ${detail('Fingerprint SHA-256', cert.fingerprint256)}
                ${detail('Chiave pubblica', cert.publicKey)}
                ${detail('Certification Authority', cert.isCA === true
                    ? 'CA:TRUE'
                    : cert.isCA === false ? 'CA:FALSE' : 'Non specificato')}
            </div>

            ${dnsTags ? `
                <div class="san-section">
                    <span class="detail-label">DNS SAN</span>
                    <div class="san-tags">${dnsTags}</div>
                </div>` : ''}

            ${ipTags ? `
                <div class="san-section">
                    <span class="detail-label">IP SAN</span>
                    <div class="san-tags">${ipTags}</div>
                </div>` : ''}
        `;

        container.appendChild(card);
    });
}

function renderStatus(container, result) {
    if (result.authorized === true) {
        container.className = 'status-box status-ok';
        container.textContent =
            'Connessione TLS autorizzata dal trust store del server.';
    } else if (result.authorized === false) {
        container.className = 'status-box status-warning';
        container.textContent =
            'Connessione TLS non autorizzata: ' +
            (result.authorizationError || 'errore di validazione');
    } else {
        container.className = 'status-box';
        container.textContent =
            'Certificati caricati localmente. Non è stata eseguita ' +
            'una verifica della fiducia della catena.';
    }

    if (result.protocol) {
        container.textContent += ' Protocollo: ' + result.protocol + '.';
    }

    if (result.cipher && result.cipher.name) {
        container.textContent += ' Cipher: ' + result.cipher.name + '.';
    }
}

function renderResult(result) {
    results.classList.remove('hidden');

    document.getElementById('resultSubtitle').textContent =
        `${result.host || 'Certificati caricati'} · ${formatDate(result.analyzedAt)}`;

    renderStatus(document.getElementById('statusBox'), result);

    renderCertificates(
        document.getElementById('certificateList'),
        result.certificates
    );
}

/* CRONOLOGIA */

async function renderHistory() {
    const body = document.getElementById('historyBody');

    try {
        const records = await getAllHistory();

        document.getElementById('historyCount').textContent =
            records.length;

        if (!records.length) {
            body.innerHTML = `
                <tr>
                    <td colspan="6" class="empty">
                        Nessuna verifica registrata
                    </td>
                </tr>`;

            closeHistoryDetail();
            return;
        }

        body.innerHTML = records.map(record => {
            const local =
                record.authorized === null ||
                record.authorized === undefined;

            let status;
            let statusClass = '';

            if (local) {
                status = 'Locale';
                statusClass = 'local';
            } else if (record.authorized) {
                status = 'Autorizzato';
            } else {
                status = 'Non autorizzato';
                statusClass = 'warning';
            }

            const selected =
                Number(record.id) === Number(selectedHistoryId);

            return `
                <tr class="history-row ${selected ? 'selected' : ''}"
                    data-id="${record.id}"
                    tabindex="0"
                    aria-label="Visualizza dettaglio ${escapeHtml(record.host)}">

                    <td>${escapeHtml(formatDate(record.analyzedAt))}</td>

                    <td>
                        <strong>${escapeHtml(record.host)}</strong>
                        ${record.port
                            ? `<div class="muted">Porta ${record.port}</div>`
                            : ''}
                    </td>

                    <td>${record.type === 'remote' ? 'TLS remoto' : 'PEM / File'}</td>

                    <td>
                        <span class="result-pill ${statusClass}">
                            ${status}
                        </span>
                    </td>

                    <td>${record.certificateCount}</td>

                    <td>
                        <button class="table-action"
                            data-action="delete"
                            data-id="${record.id}"
                            type="button">
                            Elimina
                        </button>
                    </td>
                </tr>`;
        }).join('');

    } catch (error) {
        body.innerHTML = `
            <tr>
                <td colspan="6" class="empty">
                    Errore lettura cronologia:
                    ${escapeHtml(error.message)}
                </td>
            </tr>`;
    }
}

async function showHistoryDetail(id) {
    try {
        const record = await getHistoryById(id);

        if (!record) {
            showError('Verifica non trovata');
            return;
        }

        selectedHistoryId = Number(id);

        document.getElementById('historyDetailSubtitle').textContent =
            `${record.host}` +
            (record.port ? `:${record.port}` : '') +
            ` · ${formatDate(record.analyzedAt)}`;

        renderStatus(
            document.getElementById('historyStatusBox'),
            record
        );

        renderCertificates(
            document.getElementById('historyCertificateList'),
            record.certificates
        );

        document.getElementById('historyDetail')
            .classList.remove('hidden');

        await renderHistory();

        document.getElementById('historyDetail').scrollIntoView({
            behavior: 'smooth',
            block: 'start'
        });

    } catch (error) {
        showError('Errore apertura dettaglio: ' + error.message);
    }
}

function closeHistoryDetail() {
    selectedHistoryId = null;

    document.getElementById('historyDetail')
        .classList.add('hidden');

    document.getElementById('historyCertificateList').innerHTML = '';
    document.getElementById('historyStatusBox').textContent = '';
}

document.getElementById('closeHistoryDetail')
    .addEventListener('click', async () => {
        closeHistoryDetail();
        await renderHistory();
    });

document.getElementById('historyBody')
    .addEventListener('click', async event => {

        const deleteButton = event.target.closest(
            'button[data-action="delete"]'
        );

        if (deleteButton) {
            event.stopPropagation();

            const id = Number(deleteButton.dataset.id);

            try {
                await deleteHistory(id);

                if (selectedHistoryId === id) {
                    closeHistoryDetail();
                }

                await renderHistory();
            } catch (error) {
                showError('Errore eliminazione: ' + error.message);
            }

            return;
        }

        const row = event.target.closest('tr.history-row');

        if (row) {
            await showHistoryDetail(row.dataset.id);
        }
    });

document.getElementById('historyBody')
    .addEventListener('keydown', async event => {

        if (event.key !== 'Enter' && event.key !== ' ') return;

        const row = event.target.closest('tr.history-row');

        if (!row) return;

        event.preventDefault();
        await showHistoryDetail(row.dataset.id);
    });

document.getElementById('clearHistory')
    .addEventListener('click', async () => {

        const records = await getAllHistory();

        if (!records.length) return;

        if (!confirm(
            `Vuoi eliminare tutte le ${records.length} verifiche dalla cronologia?`
        )) {
            return;
        }

        try {
            await clearHistoryDB();
            closeHistoryDetail();
            await renderHistory();
        } catch (error) {
            showError('Errore svuotamento cronologia: ' + error.message);
        }
    });

/* ESPORTAZIONE */

document.getElementById('exportPem')
    .addEventListener('click', () => {

        if (!currentResult || !currentResult.certificates?.length) return;

        const pem = currentResult.certificates
            .map(cert => cert.pem)
            .join('\n');

        downloadFile('certificate-chain.pem', pem, 'application/x-pem-file');
    });

document.getElementById('exportPng')
    .addEventListener('click', async () => {

        if (!currentResult) return;

        try {
            const module = await import(
                'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/+esm'
            );

            const canvas = await module.default(
                document.getElementById('results')
            );

            const link = document.createElement('a');
            link.download = 'tls-analysis.png';
            link.href = canvas.toDataURL('image/png');
            link.click();

        } catch (error) {
            showError('Esportazione PNG non riuscita: ' + error.message);
        }
    });

/* AVVIO */

(async function init() {
    try {
        db = await openDatabase();
        await renderHistory();
    } catch (error) {
        showError('IndexedDB non disponibile: ' + error.message);
    }
})();
