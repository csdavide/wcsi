const commander = require('commander');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const slugify = require('slugify');
const { Gitlab } = require('@gitbeaker/rest');
const pLimit = require('p-limit').default;

require('dotenv').config();

// Configurazione CLI
commander.program
  .requiredOption('-s, --search <string>', 'String to search')
  .option('-p, --pattern <string>', 'File pattern', '*')
  .option('--path <string>', 'Filtra i risultati per stringa nel percorso (case-insensitive)')
  .option('-g, --group <string>', 'Gitlab group ID')
  .option('-i, --include-subgroup', 'When you set a custom group ID, Use this option if you to also search in subgroups')
  .option('-n, --projectname <string>', 'Project name pattern')
  .option('-c, --concurrency <number>', 'Concurrent API calls', 3)
  .option('--host <string>', 'Gitlab host', process.env.GITLAB_HOST)
  .option('--token <string>', 'Gitlab token', process.env.GITLAB_TOKEN)
  .option('--retry-failed', 'Riprova solo i progetti falliti in precedenza', false)
  .parse();

const options = commander.program.opts();
const api = new Gitlab({ host: options.host, token: options.token });
const project_for_page = 100;
const limit = pLimit(parseInt(options.concurrency));

/**
 * Utility per bloccare l'esecuzione per un determinato numero di millisecondi
 */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wrapper con timeout per evitare chiamate API infinite
 */
const withTimeout = (promise, ms, label) => {
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
            reject(new Error(`⏱️ TIMEOUT dopo ${ms}ms su: ${label}`));
        }, ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
};

function log(msg) {
    const ts = new Date().toISOString().slice(11, 23);
    console.log(`[${ts}] ${msg}`);
}

function logErr(msg) {
    const ts = new Date().toISOString().slice(11, 23);
    console.error(`[${ts}] ${msg}`);
}

/**
 * Applica il filtro sul path (case-insensitive) ai risultati della ricerca.
 * Restituisce un oggetto { kept, discarded }.
 */
function applyPathFilter(results) {
    if (!options.path) {
        return { kept: results, discarded: 0 };
    }
    const needle = options.path.toLowerCase();
    const kept = results.filter(r => {
        const p = (r.path || '').toLowerCase();
        return p.includes(needle);
    });
    return { kept, discarded: results.length - kept.length };
}

function filterProjectsByPattern(projects, pattern) {
    if (!pattern) return projects;
    
    function wildcardToRegex(wildcardPattern) {
        let regexPattern = wildcardPattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        regexPattern = regexPattern.replace(/\*/g, '.*');
        return new RegExp(regexPattern, 'i');
    }
    
    const regex = wildcardToRegex(pattern);
    
    log(`🎯 Filtering projects with pattern: "${pattern}" -> Regex: ${regex}`);
    
    const filtered = projects.filter(project => {
        const name = project.name_with_namespace || project.name || '';
        const p = project.path_with_namespace || '';
        return regex.test(name) || regex.test(p);
    });
    
    log(`📊 Filtered: ${filtered.length}/${projects.length} projects match`);
    
    if (filtered.length > 0 && filtered.length <= 20) {
        log(`  Matched projects:`);
        filtered.slice(0, 10).forEach(p => {
            log(`    - ${p.name_with_namespace}`);
        });
        if (filtered.length > 10) {
            log(`    ... and ${filtered.length - 10} more`);
        }
    }
    
    return filtered;
}

async function getAllProjectsWithSubgroups(groupId, groupName = '') {
    let allProjects = [];
    let page = 1;
    let hasMore = true;
    
    log(`  🔄 Inizio recupero progetti per gruppo ${groupId} (${groupName})`);
    
    while (hasMore) {
        try {
            log(`  ⏳ [gruppo ${groupId}] Richiesta pagina ${page}...`);
            const t0 = Date.now();
            
            const projects = await withTimeout(
                api.Groups.allProjects(groupId, {
                    perPage: project_for_page,
                    page: page,
                    includeSubgroups: options.includeSubgroup
                }),
                30000,
                `Groups.allProjects(gruppo=${groupId}, pagina=${page})`
            );
            
            const elapsed = Date.now() - t0;
            log(`  ✅ [gruppo ${groupId}] Pagina ${page}: +${projects.length} progetti (${elapsed}ms)`);
            
            if (projects && projects.length > 0) {
                allProjects.push(...projects.map(p => ({ 
                    ...p, 
                    groupId: groupId, 
                    groupName: groupName 
                })));
                log(`  📦 [gruppo ${groupId}] Totale accumulato: ${allProjects.length}`);
                page++;
                hasMore = projects.length === project_for_page;
                
                if (hasMore) {
                    log(`  ⏸️  [gruppo ${groupId}] Pausa 200ms prima della prossima pagina...`);
                    await delay(200);
                } else {
                    log(`  🏁 [gruppo ${groupId}] Ultima pagina raggiunta (ricevuti ${projects.length} < 50)`);
                }
            } else {
                log(`  🏁 [gruppo ${groupId}] Nessun progetto nella pagina ${page}, fine`);
                hasMore = false;
            }
        } catch (error) {
            logErr(`  ❌ [gruppo ${groupId}] Errore pagina ${page}: ${error.message}`);
            if (error.stack) {
                logErr(`     Stack: ${error.stack.split('\n').slice(0, 3).join(' | ')}`);
            }
            hasMore = false;
        }
    }
    
    log(`  ✅ Fine recupero gruppo ${groupId}: ${allProjects.length} progetti totali`);
    return allProjects;
}

async function run() {
    log("🚀 Avvio script");
    
    const searchId = crypto.createHash('sha256')
        .update(JSON.stringify(options)).digest('hex').slice(0, 8) + '_' + slugify(options.search);

    const resultFile = path.resolve(`./search-results_${searchId}.json`);
    const failedFile = path.resolve(`./search-failed_${searchId}.json`);
    log(`📄 File risultati: ${resultFile}`);
    log(`📄 File falliti:   ${failedFile}`);
    if (options.path) {
        log(`🔎 Filtro path attivo: risultati che contengono "${options.path}"`);
    }
    
    let searchResults = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile)) : {};
    let failedItems = fs.existsSync(failedFile) ? JSON.parse(fs.readFileSync(failedFile)) : {};
    
    log(`📊 Risultati già presenti: ${Object.keys(searchResults).length} progetti`);
    log(`📊 Falliti già presenti:   ${Object.keys(failedItems).length} progetti`);

    let targetProjects;

    if (options.retryFailed) {
        log("═══════════════════════════════════════════");
        log("🔁 MODALITÀ RETRY-FAILED: recupero solo progetti falliti");
        log("═══════════════════════════════════════════");

        const failedIds = Object.keys(failedItems);
        if (failedIds.length === 0) {
            log("✅ Nessun progetto fallito da ritentare. Uscita.");
            return;
        }

        log(`🎯 Recupero dettagli per ${failedIds.length} progetti falliti...`);

        targetProjects = [];
        for (const id of failedIds) {
            const meta = failedItems[id];
            if (!meta || !meta.projectId) continue;
            try {
                const t0 = Date.now();
                const project = await withTimeout(
                    api.Projects.show(meta.projectId),
                    15000,
                    `Projects.show(${meta.projectId})`
                );
                targetProjects.push({
                    ...project,
                    groupId: meta.groupId,
                    groupName: meta.groupName
                });
                log(`  ✅ Recuperato: ${project.name_with_namespace} (${Date.now() - t0}ms)`);
            } catch (err) {
                logErr(`  ❌ Impossibile recuperare progetto ${meta.projectId} (${meta.projectName}): ${err.message}`);
                if (err.message && (err.message.includes('404') || err.message.includes('Not Found'))) {
                    delete failedItems[id];
                    fs.writeFileSync(failedFile, JSON.stringify(failedItems, null, 2));
                    logErr(`     → Progetto rimosso dai falliti (404)`);
                }
            }
        }
        log(`✅ Recuperati ${targetProjects.length}/${failedIds.length} progetti da ritentare`);
    } else {
        log("═══════════════════════════════════════════");
        log("FASE 1: Recupero gruppi");
        log("═══════════════════════════════════════════");
        
        let groups;
        if (options.group) {
            log(`🎯 Gruppo specificato manualmente: ${options.group}`);
            groups = [{ id: options.group }];
        } else {
            log("🌐 Recupero di TUTTI i gruppi via api.Groups.all()...");
            try {
                const t0 = Date.now();
                groups = await withTimeout(
                    api.Groups.all({ perPage: 100 }),
                    30000,
                    "Groups.all()"
                );
                log(`✅ Recuperati ${groups.length} gruppi in ${Date.now() - t0}ms`);
            } catch (err) {
                logErr(`❌ Errore fatale in Groups.all(): ${err.message}`);
                if (err.stack) logErr(`   Stack: ${err.stack.split('\n').slice(0, 5).join('\n   ')}`);
                throw err;
            }
        }
        
        log(`📦 Totale gruppi da processare: ${groups.length}`);

        log("═══════════════════════════════════════════");
        log("FASE 2: Recupero progetti per ogni gruppo");
        log("═══════════════════════════════════════════");
        
        let allProjects = [];
        let groupIndex = 0;

        for (const group of groups) {
            groupIndex++;
            log(`📦 [${groupIndex}/${groups.length}] Gruppo ${group.id} (${group.name || 'senza nome'})`);
            try {
                const projects = await getAllProjectsWithSubgroups(group.id, group.name);
                allProjects.push(...projects);
                log(`   → Totale progetti accumulati: ${allProjects.length}`);
            } catch (err) {
                logErr(`❌ Errore fatale sul gruppo ${group.id}: ${err.message}`);
            }
        }

        log(`✅ Recupero progetti completato: ${allProjects.length} progetti totali`);

        log("═══════════════════════════════════════════");
        log("FASE 3: Filtro progetti");
        log("═══════════════════════════════════════════");
        
        targetProjects = options.projectname 
            ? filterProjectsByPattern(allProjects, options.projectname)
            : allProjects;
    }

    log(`Elaborazione di ${targetProjects.length} progetti...`);

    log("═══════════════════════════════════════════");
    log("FASE 4: Ricerca nei progetti");
    log("═══════════════════════════════════════════");
    
    let started = 0;
    let completed = 0;
    let failed = 0;
    let totalDiscardedByPath = 0;
    const total = targetProjects.length;

    await Promise.all(targetProjects.map(project => limit(async () => {
        if (searchResults[project.id]) {
            completed++;
            log(`[${completed}/${total}] ⏭️  Già presente: ${project.name_with_namespace}`);
            return;
        }

        const current = ++started;
        log(`[${current}/${total}] ▶ Ricerca in: ${project.name_with_namespace}`);
        
        const filter = [options.search];
        if (options.pattern !== '*') filter.push(`filename:${options.pattern}`);
        
        let attempts = 0;
        const maxAttempts = 6;
        let success = false;

        while (attempts < maxAttempts && !success) {
            try {
                const t0 = Date.now();
                const results = await withTimeout(
                    api.Search.all("blobs", filter.join(' '), { projectId: project.id }),
                    60000,
                    `Search.all(project=${project.name_with_namespace})`
                );
                const elapsed = Date.now() - t0;

                // ============================================================
                // FILTRO SUL PATH
                // ============================================================
                const { kept, discarded } = applyPathFilter(results);
                totalDiscardedByPath += discarded;

                searchResults[project.id] = {
                    projectId: project.id,
                    projectName: project.name_with_namespace,
                    chunks: kept.map(e => ({
                        path: e.path,
                        data: e.data.replace(/\t/g, "  ").split("\n")
                    }))
                };			
                fs.writeFileSync(resultFile, JSON.stringify(searchResults, null, 2));

                if (failedItems[project.id]) {
                    delete failedItems[project.id];
                    fs.writeFileSync(failedFile, JSON.stringify(failedItems, null, 2));
                    log(`  🧹 Rimosso dai falliti: ${project.name_with_namespace}`);
                }

                success = true;
                completed++;
                
                const discardMsg = discarded > 0 ? `, ${discarded} scartati dal filtro path` : '';
                log(`[${completed}/${total}] ✅ Completato: ${project.name_with_namespace} (${kept.length}/${results.length} risultati${discardMsg}, ${elapsed}ms)`);
                
                await delay(200);

            } catch (e) {
                attempts++;
                const isRateLimit = (e.description && e.description.includes('429')) || 
                                    (e.message && e.message.includes('429')) ||
                                    (e.status === 429);

                if (isRateLimit && attempts < maxAttempts) {
                    const jitter = Math.floor(Math.random() * 1000);
                    const waitTime = (Math.pow(2, attempts) * 1500) + jitter;
                    
                    logErr(`⚠️  [429] Rate limit su "${project.name_with_namespace}". Tentativo ${attempts}/${maxAttempts}. Attesa ${(waitTime / 1000).toFixed(2)}s...`);
                    await delay(waitTime);
                } else {
                    completed++;
                    failed++;
                    
                    const failReason = isRateLimit 
                        ? `Rate limit esaurito dopo ${maxAttempts} tentativi` 
                        : (e.message || 'Errore sconosciuto');
                    
                    failedItems[project.id] = {
                        projectId: project.id,
                        projectName: project.name_with_namespace,
                        groupId: project.groupId,
                        groupName: project.groupName,
                        attempts: attempts,
                        maxAttempts: maxAttempts,
                        reason: failReason,
                        failedAt: new Date().toISOString()
                    };
                    fs.writeFileSync(failedFile, JSON.stringify(failedItems, null, 2));
                    
                    logErr(`[${completed}/${total}] ❌ Fallito: ${project.name_with_namespace} - ${failReason}`);
                    logErr(`     → Tracciato in ${failedFile}`);
                    break;
                }
            }
        }
    })));
	
    log("═══════════════════════════════════════════");
    log(`✅ Ricerca completata! ${completed}/${total} progetti processati.`);
    log(`   - Successi: ${Object.keys(searchResults).length}`);
    log(`   - Falliti:  ${failed}`);
    if (options.path) {
        log(`   - Risultati scartati dal filtro path: ${totalDiscardedByPath}`);
    }
    log(`📄 Risultati salvati in: ${resultFile}`);
    log(`📄 Falliti salvati in:  ${failedFile}`);
    log("═══════════════════════════════════════════");
}

run()
  .then(() => {
    log("🏁 Tutto completato. Uscita.");
    process.exit(0);
  })
  .catch((err) => {
    logErr(`💥 Errore fatale: ${err.message}`);
    if (err.stack) logErr(err.stack);
    process.exit(1);
  });