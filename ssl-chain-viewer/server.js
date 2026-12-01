'use strict';

const express = require('express');
const tls = require('tls');
const crypto = require('crypto');
const net = require('net');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT || 3100);

app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function parseCertificate(cert) {
    let x509;

    if (cert instanceof crypto.X509Certificate) {
        x509 = cert;
    } else if (cert && cert.raw) {
        x509 = new crypto.X509Certificate(cert.raw);
    } else {
        x509 = new crypto.X509Certificate(cert);
    }

    const san = x509.subjectAltName || '';

    const dns = [...san.matchAll(/DNS:([^,\s]+)/g)]
        .map(m => m[1]);

    const ips = [...san.matchAll(/IP Address:([^,\s]+)/g)]
        .map(m => m[1]);

    const subject = {};
    const issuer = {};

    function parseDN(value, target) {
        value.split(/\n|,/).forEach(part => {
            const index = part.indexOf('=');

            if (index > 0) {
                target[part.slice(0, index).trim()] =
                    part.slice(index + 1).trim();
            }
        });
    }

    parseDN(x509.subject, subject);
    parseDN(x509.issuer, issuer);

    // Basic Constraints: identifica le CA.
    const basicConstraints = x509.ca;

    return {
        subject: x509.subject,
        issuer: x509.issuer,
        subjectFields: subject,
        issuerFields: issuer,
        commonName: subject.CN || '',
        dns,
        ips,
        isCA: basicConstraints,
        validFrom: x509.validFrom,
        validTo: x509.validTo,
        validFromTimestamp: Date.parse(x509.validFrom),
        validToTimestamp: Date.parse(x509.validTo),
        expired: Date.now() > Date.parse(x509.validTo),
        notYetValid: Date.now() < Date.parse(x509.validFrom),
        serialNumber: x509.serialNumber,
        fingerprint: x509.fingerprint,
        fingerprint256: x509.fingerprint256,
        publicKey: x509.publicKey.asymmetricKeyType,
        pem: x509.toString()
    };
}

function getCertificateChain(cert) {
    const result = [];
    const visited = new Set();

    let current = cert;

    while (current && current.raw) {
        const fingerprint = current.fingerprint256;

        if (visited.has(fingerprint)) break;
        visited.add(fingerprint);

        result.push(parseCertificate(current));

        const issuer = current.issuerCertificate;

        if (!issuer || issuer === current) break;

        current = issuer;
    }

    return result;
}

function validateHost(host) {
    if (typeof host !== 'string' || !host.trim()) {
        throw new Error('Host non specificato');
    }

    host = host.trim();

    if (
        host.length > 253 ||
        /[\s/\\@]/.test(host) ||
        host.includes('://')
    ) {
        throw new Error('Nome host non valido');
    }

    return host;
}

function analyzeRemote(host, port) {
    return new Promise((resolve, reject) => {
        const socket = tls.connect({
            host,
            port,
            servername: net.isIP(host) ? undefined : host,
            rejectUnauthorized: false,
            timeout: 12000
        });

        socket.once('secureConnect', () => {
            try {
                const peer = socket.getPeerCertificate(true);

                if (!peer || !peer.raw) {
                    socket.destroy();
                    return reject(
                        new Error('Il server non ha restituito un certificato')
                    );
                }

                const certificates = getCertificateChain(peer);

                const result = {
                    host,
                    port,
                    type: 'remote',
                    analyzedAt: new Date().toISOString(),
                    authorized: socket.authorized,
                    authorizationError: socket.authorizationError || null,
                    protocol: socket.getProtocol(),
                    cipher: socket.getCipher(),
                    certificates
                };

                socket.end();
                resolve(result);
            } catch (error) {
                socket.destroy();
                reject(error);
            }
        });

        socket.once('timeout', () => {
            socket.destroy();
            reject(new Error('Timeout durante la connessione TLS'));
        });

        socket.once('error', reject);
    });
}

function extractPemCertificates(input) {
    if (typeof input !== 'string' || !input.trim()) {
        throw new Error('Nessun certificato PEM specificato');
    }

    const blocks = input.match(
        /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g
    );

    if (!blocks || !blocks.length) {
        throw new Error('Nessun certificato PEM trovato');
    }

    if (blocks.length > 100) {
        throw new Error('Massimo 100 certificati per analisi');
    }

    return blocks.map(block => parseCertificate(block));
}

app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', version: '1.4.0' });
});

app.get('/api/analyze', async (req, res) => {
    try {
        const host = validateHost(req.query.host);
        const port = Number(req.query.port || 443);

        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            throw new Error('Porta non valida');
        }

        res.json(await analyzeRemote(host, port));
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/analyze-pem', (req, res) => {
    try {
        const certificates = extractPemCertificates(req.body.pem);

        res.json({
            type: 'pem',
            host: 'Certificati caricati',
            port: null,
            analyzedAt: new Date().toISOString(),
            authorized: null,
            authorizationError: null,
            certificates
        });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`TLS Chain Inspector disponibile su http://localhost:${PORT}`);
});
