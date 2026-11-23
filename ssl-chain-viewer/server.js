
'use strict';

const express = require('express');
const tls = require('tls');
const crypto = require('crypto');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT || 3100);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function parseSubjectAltNames(value) {
    if (!value) return [];

    return value
        .split(/,\s*(?=(?:DNS|IP Address|IP|URI|email):)/i)
        .map(item => item.trim())
        .filter(Boolean)
        .map(item => {
            const separator = item.indexOf(':');

            if (separator === -1) {
                return {
                    type: 'OTHER',
                    value: item
                };
            }

            return {
                type: item.substring(0, separator).trim(),
                value: item.substring(separator + 1).trim()
            };
        });
}

// Recupera le informazioni TLS e la catena dei certificati
function inspectHost(host, port = 443) {
    return new Promise((resolve, reject) => {
        const socket = tls.connect({
            host,
            port,
            servername: host,
            rejectUnauthorized: false,
            timeout: 10000
        });

        socket.once('secureConnect', () => {
            try {
                const peer = socket.getPeerCertificate(true);
                const certificates = [];
                const visited = new Set();

                let cert = peer;

                while (cert && cert.raw) {
                    const fingerprint = cert.fingerprint256 ||
                        crypto.createHash('sha256')
                            .update(cert.raw)
                            .digest('hex');

                    if (visited.has(fingerprint)) break;
                    visited.add(fingerprint);

                    const x509 = new crypto.X509Certificate(cert.raw);

                    certificates.push({
                        subject: x509.subject,
                        issuer: x509.issuer,
                        serialNumber: x509.serialNumber,
                        validFrom: x509.validFrom,
                        validTo: x509.validTo,
                        fingerprintSHA256: x509.fingerprint256,
                        subjectAltName: x509.subjectAltName,
						sans: parseSubjectAltNames(x509.subjectAltName),
                        ca: x509.ca,
                        publicKey: x509.publicKey.asymmetricKeyType,
                        pem: x509.toString()
                    });

                    cert = cert.issuerCertificate;

                    if (!cert || cert === peer) break;
                }

                const result = {
                    host,
                    port,
                    tlsConnected: true,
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

        socket.once('error', reject);

        socket.setTimeout(10000, () => {
            socket.destroy(new Error('TLS connection timeout'));
        });
    });
}

// API HTTP
app.post('/api/inspect', async (req, res) => {
    const { host, port = 443 } = req.body || {};

    if (
        typeof host !== 'string' ||
        !host.trim() ||
        !Number.isInteger(Number(port)) ||
        Number(port) < 1 ||
        Number(port) > 65535
    ) {
        return res.status(400).json({
            error: 'Host o porta non validi'
        });
    }

    try {
        const result = await inspectHost(host.trim(), Number(port));
        res.json(result);

    } catch (error) {
        res.status(502).json({
            error: error.message
        });
    }
});

// Avvio server
app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server avviato: http://localhost:${PORT}`);
});
