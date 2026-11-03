# GitLab Code Search Tool

Uno script Node.js progettato per eseguire ricerche testuali (*code search*) all'interno di uno o più gruppi GitLab. Lo script è ottimizzato per gestire grandi quantità di progetti, recuperare i risultati in modo concorrente, gestire i rate limit dell'API e salvare i risultati su file per consentire la ripresa in caso di interruzione.

---

## 📋 Prerequisiti

* **Node.js**: versione 16 o superiore consigliata.
* **GitLab Token**: Un *Personal Access Token* di GitLab con i permessi `read_api` (o `api` se si desidera accedere a tutte le funzionalità).

---

## 🚀 Installazione

1. Clona il repository o crea una cartella per il progetto.
2. Inizializza il progetto Node.js e installa le dipendenze:

```bash
npm init -y
npm install commander dotenv slugify @gitbeaker/rest p-limit
```

3. Crea un file `.env` nella root del progetto e inserisci le tue credenziali GitLab:

```env
GITLAB_HOST="https://gitlab.com" # o l'URL della tua istanza GitLab self-hosted
GITLAB_TOKEN="il_tuo_personal_access_token"
```

---

## 🛠️ Utilizzo

Lo script si esegue da riga di comando. Ecco la sintassi base:

```bash
node script.js -s "stringa_da_cercare" [opzioni]
```

### Esempi di utilizzo

#### 1. Ricerca semplice in tutti i gruppi
Cerca la parola `"password"` in tutti i progetti di tutti i gruppi a cui hai accesso.

```bash
node script.js -s "password"
```

#### 2. Ricerca in un gruppo specifico, inclusi i sottogruppi
Cerca `"TODO"` nel gruppo con ID `123`, includendo i progetti dei sottogruppi.

```bash
node script.js -s "TODO" -g 123 -i
```

#### 3. Ricerca con filtro sul percorso e concorrenza aumentata
Cerca `"apiKey"` in tutti i gruppi, ma mostra solo i risultati i cui file si trovano in una cartella che contiene la parola `"config"`. Aumenta le chiamate API concorrenti a `10`.

```bash
node script.js -s "apiKey" --path "config" -c 10
```

#### 4. Ricerca solo in progetti con un nome specifico
Cerca `"bug"` solo nei progetti il cui nome contiene la parola `"backend"`.

```bash
node script.js -s "bug" -n "*backend*"
```

#### 5. Ripristinare i progetti falliti
Se un'esecuzione precedente ha generato errori per alcuni progetti, puoi riprovare solo quelli.

```bash
node script.js -s "password" --retry-failed
```

---

## ⚙️ Opzioni CLI

| Opzione | Alias | Descrizione | Default |
| :--- | :--- | :--- | :--- |
| `--search` | `-s` | **(Obbligatorio)** La stringa da cercare all'interno del codice. | - |
| `--pattern` | `-p` | Filtro sul nome del file (es. `*.js`, `*.md`). | `*` |
| `--path` | - | Filtra i risultati mostrando solo i file il cui percorso contiene questa stringa (case-insensitive). | - |
| `--group` | `-g` | ID specifico di un gruppo GitLab in cui cercare. | Tutti i gruppi |
| `--include-subgroup` | `-i` | Se impostato, la ricerca include anche i sottogruppi del gruppo specificato con `-g`. | `false` |
| `--projectname` | `-n` | Filtra i progetti per nome (supporta `*` come wildcard). | - |
| `--concurrency` | `-c` | Numero di chiamate API concorrenti. | `3` |
| `--host` | - | URL dell'istanza GitLab. | `GITLAB_HOST` (da `.env`) |
| `--token` | - | Personal Access Token di GitLab. | `GITLAB_TOKEN` (da `.env`) |
| `--retry-failed` | - | Se impostato, riprova solo i progetti che sono falliti nell'ultima esecuzione. | `false` |

---

## 📂 File Generati

Lo script genera due file JSON nella directory corrente. I nomi dei file includono un hash generato automaticamente basato sulla stringa di ricerca e sulle opzioni, per evitare conflitti tra ricerche diverse.

* **`search-results_<id>.json`**: Contiene i risultati della ricerca. La struttura è un oggetto dove le chiavi sono gli ID dei progetti e i valori contengono i dettagli e i frammenti di codice trovati.
* **`search-failed_<id>.json`**: Contiene i dettagli dei progetti che hanno fallito la ricerca (es. per timeout o errori API). Viene usato dalla modalità `--retry-failed`.
