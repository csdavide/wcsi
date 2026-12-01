# TLS Chain Inspector

Applicazione Node.js per analizzare catene di certificati SSL/TLS.

## Requisiti

- Node.js >= 18
- npm

## Avvio

```bash
npm install
npm start
```

Aprire http://localhost:3100

## Funzionalità

- Analisi TLS di host remoti.
- Caricamento certificati PEM, CRT, CER e TXT.
- Incolla certificati PEM.
- Visualizzazione dettagli X.509.
- Classificazione automatica Root CA, Intermediate CA e Server.
- Icone SVG dedicate:
  - Root CA: corona.
  - Intermediate CA: catena.
  - Server certificate: scudo.
- DNS SAN e IP SAN separati.
- Esportazione PEM e PNG.
- Cronologia IndexedDB.
- Dettaglio inline nella cronologia.
- Eliminazione singola e totale delle verifiche.

## Classificazione

La classificazione usa Basic Constraints (CA:TRUE/FALSE).

- CA:TRUE e Subject uguale a Issuer: Root CA.
- CA:TRUE e Subject diverso da Issuer: Intermediate CA.
- CA:FALSE: Server certificate.

La classificazione non sostituisce la verifica crittografica della catena.

## IndexedDB

Database: TLSChainInspectorDB

Object store: history

La cronologia è locale al browser e non viene inviata al server.

## API

- GET /api/health
- GET /api/analyze?host=example.com&port=443
- POST /api/analyze-pem

## Sicurezza

L'analisi TLS usa rejectUnauthorized=false per consentire
l'ispezione di certificati non attendibili o scaduti.

Non esporre pubblicamente l'applicazione senza autenticazione,
limitazione degli host consentiti, rate limiting e protezione SSRF.
