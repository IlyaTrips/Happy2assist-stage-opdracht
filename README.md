# Stage-opdracht DevOps – Happy2Assist (Notes-app)

- **Live (prod):** https://ilya.stage.happy2assist.be
- **Live (dev):** https://dev.ilya.stage.happy2assist.be
- **Repository:** https://github.com/IlyaTrips/Happy2assist-stage-opdracht
- **Behaald niveau:** Niveau 1 en 2 volledig, plus **zero-downtime uit niveau 3** (aangetoond met metingen). De overige onderdelen van niveau 3 en niveau 4 zijn niet gedaan.

Een kleine notitie-app (Node.js/Express + PostgreSQL) in een container, op k3s, uitgerold via GitOps (ArgoCD) met een aparte dev- en prod-omgeving uit dezelfde Helm-chart.

> **Placeholders in deze README:** `<SERVER_IP>`, `<USER>`, `<EMAIL>`, `<DOMEIN>` (bv. `ilya.stage.happy2assist.be`), `<DB_USER>` en `<DB_NAME>` vul je zelf in. Wachtwoorden en tokens staan nergens in deze repo; ze worden op de server gegenereerd.

---

## 1. Opbouw

```
Ontwikkelaar
    | git push / git tag v*
    v
GitHub (repo)  --->  GitHub Actions: npm test -> docker build -> smoke test -> Trivy scan
    |                       |
    |                       | (enkel bij tag v*) push
    |                       v
    |                 ghcr.io/ilyatrips/notes-app:<tag>
    |
    | ArgoCD kijkt naar helm/notes-app in main
    v
+--------------------------- k3s (1 node, Ubuntu 24.04) ---------------------------+
|  Firewall: enkel 22, 80, 443                                                     |
|                                                                                  |
|  Internet -> Traefik (80 -> 443 redirect, security-headers middleware)           |
|                 |   cert-manager + Let's Encrypt (HTTP-01)                       |
|                 v                                                                |
|   namespace dev                          namespace prod                          |
|   notes-app x2 (+ PodDisruptionBudget)   idem                                    |
|      --NetworkPolicy--> postgres         idem                                    |
|   CronJob pg-backup (eigen PVC)          idem                                    |
|                                                                                  |
|   namespace argocd:  Application notes-dev (auto sync)                           |
|                      Application notes-prod (enkel manuele sync)                 |
+----------------------------------------------------------------------------------+
```

### Repo-indeling

```
.github/workflows/ci.yml        CI: test, build, smoke test, Trivy, push op tag
app/                            Node.js-app (app.js = routes, index.js = start + nette afsluiting), tests, Dockerfile
helm/notes-app/                 Helm-chart (app, postgres, ingress, middlewares, networkpolicy, backup, pdb)
  values.yaml                   standaardwaarden (o.a. image.tag)
  values-dev.yaml               dev: host, replicaCount
  values-prod.yaml              prod: host, replicaCount
argocd/                         ArgoCD-config (values voor installatie + 2 Applications)
docs/restore-job.yaml           Job om een back-up terug te zetten (manueel toegepast)
docs/*.log                      Meetlogs van de zero-downtime-tests (voor en na)
.gitignore                      node_modules, .env, logbestanden
```

---

## 2. Alles opnieuw opzetten op een lege server

Alle commando's draaien op de server, tenzij anders vermeld.

### Stap 1 – Server voorbereiden en beveiligen
```bash
ssh -i <pad-naar-privesleutel> <USER>@<SERVER_IP>
sudo apt update && sudo apt upgrade -y
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades      # kies "Yes"

sudo tee /etc/ssh/sshd_config.d/99-hardening.conf << 'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
EOF
sudo sshd -t && sudo systemctl restart ssh
# Test in een TWEEDE terminal voor je de eerste sluit!

sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp
sudo ufw enable && sudo ufw status
```

### Stap 2 – k3s en Helm
```bash
curl -sfL https://get.k3s.io | sh -
mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config
sudo chown $USER:$USER ~/.kube/config && chmod 600 ~/.kube/config
echo 'export KUBECONFIG=~/.kube/config' >> ~/.bashrc && export KUBECONFIG=~/.kube/config
kubectl get nodes
curl https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
```

### Stap 3 – cert-manager en ClusterIssuer
```bash
helm repo add jetstack https://charts.jetstack.io && helm repo update
helm install cert-manager jetstack/cert-manager -n cert-manager --create-namespace --set crds.enabled=true
kubectl get pods -n cert-manager

cat > cluster-issuer.yaml << 'EOF'
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-prod
spec:
  acme:
    email: <EMAIL>
    server: https://acme-v02.api.letsencrypt.org/directory
    privateKeySecretRef:
      name: letsencrypt-prod-key
    solvers:
      - http01:
          ingress:
            ingressClassName: traefik
EOF
kubectl apply -f cluster-issuer.yaml
```

### Stap 4 – Image (via CI)
Het image wordt gebouwd door GitHub Actions. Een tag `vX.Y.Z` pushen publiceert `ghcr.io/ilyatrips/notes-app:vX.Y.Z`.
Eenmalig: GitHub -> Packages -> `notes-app` -> Package settings -> *Manage Actions access* -> repo toevoegen met rol **Write**, en visibility op **Public** zetten (zodat k3s zonder pull-secret kan ophalen).

### Stap 5 – Namespaces en secrets (gegenereerd op de server, nooit in git)
```bash
git clone https://github.com/IlyaTrips/Happy2assist-stage-opdracht && cd Happy2assist-stage-opdracht
for ns in dev prod; do
  kubectl create namespace $ns
  kubectl create secret generic db-credentials -n $ns --from-literal=password="$(openssl rand -base64 24)"
done
```
Pas `values-dev.yaml` en `values-prod.yaml` aan met je eigen `<DOMEIN>`. Let op: `replicaCount` staat in die bestanden **helemaal links**, niet onder `ingress:` (zie "Wat misliep").

### Stap 6 – ArgoCD installeren
Zet in `argocd/values.yaml` je eigen hostnaam voor ArgoCD, zowel bij `global.domain` en `configs.cm.url` als bij `server.ingress.hostname`. De `url` bepaalt waar ArgoCD naartoe verwijst (bv. na uitloggen); zonder die instelling staat hij op `argocd.example.com`.
```bash
helm repo add argo https://argoproj.github.io/argo-helm && helm repo update
helm install argocd argo/argo-cd -n argocd --create-namespace -f argocd/values.yaml
kubectl get pods -n argocd
```
Het initiële admin-wachtwoord staat in het Kubernetes-secret `argocd-initial-admin-secret` in de namespace `argocd`. Na de eerste login:
1. Wijzig het in de UI (*User Info* -> *Update Password*) naar een sterk wachtwoord uit een wachtwoordmanager.
2. Verwijder het initiële secret: `kubectl -n argocd delete secret argocd-initial-admin-secret`.
3. Controleer dat het wachtwoord niet in de shell-geschiedenis staat (gebruik de UI of `read -s`, geen wachtwoord in een commando typen).

ArgoCD is publiek bereikbaar, dus een sterk wachtwoord (of liever SSO) is belangrijk.

### Stap 7 – Omgevingen uitrollen via GitOps
```bash
kubectl apply -f argocd/notes-dev.yaml -f argocd/notes-prod.yaml
kubectl get applications -n argocd
```
- `notes-dev` synct automatisch (`automated`, `prune`, `selfHeal`).
- `notes-prod` heeft geen `automated`: klik in de ArgoCD-UI op **Sync**.

### Stap 8 – Controleren
```bash
kubectl get pods,pvc,ingress,certificate,pdb -n dev
kubectl get pods,pvc,ingress,certificate,pdb -n prod       # 2 pods notes-app, 1 PDB
curl -i https://<DOMEIN>/health
curl -sI http://<DOMEIN> | head -3                              # 308 naar https
curl -sI https://<DOMEIN>/health | grep -iE "strict|content-security|x-frame|x-content|referrer"
```
Vanaf een ander netwerk (laptop of hotspot) de firewall testen:
```powershell
Test-NetConnection <SERVER_IP> -Port 22      # True
Test-NetConnection <SERVER_IP> -Port 443     # True
Test-NetConnection <SERVER_IP> -Port 6443    # False
Test-NetConnection <SERVER_IP> -Port 5432    # False
```

### Stap 9 – Een nieuwe versie uitrollen (de GitOps-flow)
1. Codewijziging committen en pushen naar `main` (CI draait: test, build, Trivy).
2. Tag maken: `git tag vX.Y.Z && git push origin vX.Y.Z` en wachten tot het image in ghcr.io staat.
3. `image.tag` aanpassen in `helm/notes-app/values.yaml`, committen en pushen. Controleer met `grep -n tag helm/notes-app/values*.yaml` dat `values-dev.yaml` en `values-prod.yaml` de tag niet overschrijven.
4. ArgoCD ziet de wijziging: dev wordt vanzelf bijgewerkt, prod staat op *OutOfSync* tot er manueel gesynct wordt.
5. Door de rolling-update-instellingen (sectie 3b) valt de site tijdens de uitrol niet weg.

> Volgorde is belangrijk: eerst het image bouwen, pas daarna de tag in git zetten (zie "Wat misliep").

### Stap 10 – Back-up en restore
De CronJob `pg-backup` maakt elke nacht om 02:00 een `pg_dump -Fc` op een aparte PVC en bewaart 7 dagen.
```bash
# Back-up nu draaien en wachten tot hij klaar is
kubectl create job --from=cronjob/pg-backup backup-manual -n prod
kubectl wait --for=condition=complete job/backup-manual -n prod --timeout=120s
kubectl logs -n prod job/backup-manual

# Restore (neemt de nieuwste dump)
kubectl apply -f docs/restore-job.yaml
kubectl wait --for=condition=complete job/pg-restore -n prod --timeout=180s
kubectl logs -n prod job/pg-restore
kubectl delete job backup-manual pg-restore -n prod       # opruimen
```

**Bewijs van een echte restore (prod):**
1. Notitie toegevoegd via `POST /notes`.
2. Back-up gemaakt met de job hierboven.
3. `TRUNCATE notes;` uitgevoerd in Postgres; `GET /notes` gaf `[]`.
4. Restore-job gedraaid; de log toonde welke dump werd teruggezet.
5. `GET /notes` gaf de notitie opnieuw terug.

---

## 3. Wat er in de chart zit

| Onderdeel | Bestand | Wat het doet |
| --- | --- | --- |
| Per-omgeving config | `values-dev.yaml`, `values-prod.yaml` | Host en `replicaCount` (2) per omgeving; de rest komt uit `values.yaml`. |
| Ingress + redirect | `templates/ingress.yaml` | TLS via cert-manager, `redirect-https`-middleware (308). |
| Security headers | `templates/middleware-headers.yaml` | Traefik-middleware: CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy. |
| NetworkPolicy | `templates/networkpolicy.yaml` | Enkel de app en de back-upjobs bereiken Postgres op 5432. |
| Back-up | `templates/backup.yaml` | PVC + CronJob met `pg_dump`. |
| Probes, resources, rolling update | `templates/deployment.yaml` | Readiness/liveness op `/health`, requests en limits, zero-downtime-instellingen (sectie 3b). |
| PodDisruptionBudget | `templates/pdb.yaml` | `minAvailable: 1`: een drain of node-onderhoud kan nooit beide app-pods tegelijk weghalen. |

**NetworkPolicy getest:** een tijdelijke pod in `dev` kreeg geen verbinding met Postgres, terwijl de app normaal werkte.

**Firewall getest van buitenaf:** enkel 22, 80 en 443 zijn bereikbaar; 6443 (Kubernetes-API), 10250 (kubelet) en 5432 (Postgres) zijn geblokkeerd door UFW. De Kubernetes-API is dus alleen via SSH op de server te gebruiken.

---

## 3b. Zero-downtime (niveau 3)

**Doel:** een nieuwe versie uitrollen, of één pod verliezen, zonder dat de site even wegvalt.

### Wat ik aangepast heb

| Maatregel | Waar | Waarom |
| --- | --- | --- |
| `replicaCount: 2` | `values-dev.yaml`, `values-prod.yaml` | Er is altijd een tweede pod die verkeer opvangt. |
| `strategy: RollingUpdate`, `maxUnavailable: 0`, `maxSurge: 1` | `deployment.yaml` | Een oude pod verdwijnt pas als de nieuwe klaar is. |
| `minReadySeconds: 5` | `deployment.yaml` | Een nieuwe pod telt pas als beschikbaar nadat hij 5 s stabiel is. |
| Readiness-probe `periodSeconds: 5`, `failureThreshold: 2` | `deployment.yaml` | Traefik krijgt sneller te horen wanneer een pod (niet meer) klaar is. |
| `preStop: sleep 10` | `deployment.yaml` | Traefik heeft tijd om de pod uit zijn lijst te halen voordat de app stopt. |
| `terminationGracePeriodSeconds: 30` | `deployment.yaml` | Langer dan de preStop (10 s) plus de afsluittijd van de app. |
| PodDisruptionBudget `minAvailable: 1` | `templates/pdb.yaml` | Vrijwillige verstoringen (drain) kunnen niet beide pods tegelijk raken. |
| SIGTERM-afhandeling: `server.close()`, daarna `pool.end()`, noodrem na 20 s | `app/index.js` | De app maakt lopende verzoeken af en sluit de databankverbindingen netjes. |
| `keepAliveTimeout` 65 s, `headersTimeout` 66 s | `app/index.js` | Node sluit idle verbindingen standaard na 5 s, terwijl de proxy ze hergebruikt; dat geeft sporadische 502's. |

### Hoe ik het gemeten heb
Een lus stuurt elke 0,2 s een verzoek naar `/health` en logt de statuscode. Ondertussen voer ik de verstoring uit en tel ik de niet-200-antwoorden.

```bash
while true; do
  echo "$(date +%T) $(curl -s -o /dev/null -w '%{http_code}' --max-time 2 https://dev.ilya.stage.happy2assist.be/health)"
  sleep 0.2
done | tee meting.log
grep -vc ' 200$' meting.log      # aantal foutcodes
wc -l meting.log                 # aantal verzoeken
```

### Resultaten (logs in `docs/`)

| Test | Omgeving | Replicas | Verzoeken | Foutcodes |
| --- | --- | --- | --- | --- |
| Baseline 1: rollout restart (voor) | dev | 1 | n.v.t. | 0 |
| Baseline 2: pod verwijderen (voor) | dev | 1 | n.v.t. | **44 × 503** (ca. 11 s) |
| Rollout restart (na) | dev | 2 | 108 | **0** |
| Eén pod verwijderen (na) | dev | 2 | 544 | **0** |
| Alle pods tegelijk verwijderen (na) | dev | 2 | 88 | 16 × 503 (ca. 3 s) |
| Uitrol naar v0.2.2 en herstart (na) | prod | 2 | 112 | **0** |

**Interpretatie:** met één replica gaf het verwijderen van de pod ongeveer 11 seconden 503's, tot de nieuwe pod klaar was. Met twee replicas en de bovenstaande instellingen verdwijnen die fouten bij een uitrol en bij het verlies van één pod.

**Beperking (eerlijk):** als je beide pods tegelijk verwijdert (`kubectl delete pod -l app=notes-app`), is er heel even geen enkele pod klaar en krijg je wel 503's. Een PodDisruptionBudget beschermt alleen tegen *vrijwillige* verstoringen (drain, rollout), niet tegen een directe delete. Zero-downtime geldt dus voor uitrollen en het verlies van één pod, niet voor het gelijktijdig wegvallen van alle pods. De databank blijft één pod: een herstart daarvan is nog steeds een korte onderbreking (zie verbeterpunten).

---

## 4. Keuzes en waarom

- **Node.js + Express + pg:** klein en precies wat de drie endpoints nodig hebben. De routes zitten in `app.js` (krijgt de databankverbinding als parameter) en het opstarten in `index.js`, zodat ik de routes kan testen met een nep-databank, zonder echte Postgres in de CI.
- **Multi-stage Dockerfile op `node:22-alpine`, `USER node`:** klein image, niet als root. In de eindimage verwijder ik **npm en yarn**, omdat de app enkel `node` nodig heeft. Dat haalde de kwetsbaarheden weg die Trivy vond in npm's `tar`, en verkleint het aanvalsoppervlak.
- **Trivy met `exit-code 1` op HIGH/CRITICAL (`ignore-unfixed`):** de build faalt zodat een kwetsbaar image nooit gepusht wordt. Fixes die nog niet bestaan blokkeren de build niet.
- **Image pushen enkel bij een tag `v*` met `GITHUB_TOKEN`:** geen persoonlijke token in CI. Versies zijn traceerbaar.
- **ArgoCD met één chart voor dev en prod:** dev volgt `main` automatisch (snelle feedback), prod enkel na een bewuste manuele sync (controle).
- **Traefik-middleware voor headers:** Traefik zit al in k3s, en de headers staan in de chart, dus ze gelden voor elke omgeving. De CSP is strikt omdat dit enkel een JSON-API is.
- **`app.disable('x-powered-by')`:** Express verraadde zich in de headers; dat heb ik verwijderd.
- **Back-up op een aparte PVC met `pg_dump -Fc`:** simpel en herstelbaar met `pg_restore`. De jobs wachten met `pg_isready` tot Postgres bereikbaar is.
- **Zero-downtime met twee replicas, rolling update en PDB:** dat is de standaardmanier in Kubernetes en vraagt geen extra componenten. Ik heb gekozen om het eerst te meten (baseline), pas dan aan te passen en daarna dezelfde meting te herhalen, zodat het effect bewezen is en niet alleen aangenomen.
- **Eerst testen op dev via een aparte branch (`niveau3`), pas daarna naar `main` en prod:** een veilige terugvaloptie (tag `niveau2-klaar`) en prod blijft ongemoeid tot de test geslaagd is.
- **Secrets op de server gegenereerd:** nooit in git. Voor een echte klant zou ik Sealed Secrets of SOPS gebruiken (niet gedaan).

---

## 5. Wat misliep, wat niet gedaan is, en wat ik met meer tijd zou doen

**Wat misliep onderweg (en hoe ik het oploste)**

| Probleem | Oorzaak | Oplossing |
| --- | --- | --- |
| CI: `Unable to resolve action trivy-action@0.28.0` | De tags van de Trivy-action zijn hernoemd naar een `v`-prefix. | `trivy-action@v0.36.0`. |
| CI: workflow werd niet gezien | Bestand stond in `.git/workflows` in plaats van `.github/workflows`. | Verplaatst. |
| Trivy-build faalde op `node-tar` (HIGH/CRITICAL) | Zat in npm uit de basisimage, niet in mijn app. | npm en yarn verwijderd uit de eindimage. |
| Container zou crashen na het splitsen van `index.js` en `app.js` | Dockerfile kopieerde enkel `index.js`. | `COPY index.js app.js ./`; smoke test in CI. |
| `push: permission_denied: write_package` | Package was in niveau 1 met een persoonlijke token gemaakt en hoorde niet bij de repo. | Repo toegevoegd met rol Write bij *Manage Actions access*. |
| `ImagePullBackOff` op dev | `values.yaml` wees naar een tag waarvan het image nog niet bestond. | Eerst tag/image maken, daarna pas de chart aanpassen. De oude pod bleef intussen draaien (rolling update), dus geen downtime. |
| `notes-dev` bleef `Progressing` | De PVC van de back-up (local-path) blijft `Pending` tot een pod hem gebruikt. | Eenmalig een back-up-job gedraaid; daarna `Healthy`. |
| Back-up-/restore-jobs: `Connection refused` bij de eerste poging | Vermoedelijk de NetworkPolicy die op een verse pod enkele seconden nodig heeft (niet zeker vastgesteld). | Wachtlus met `pg_isready` in beide jobs. |
| Eerste restore-test bewees niets | Ik draaide de stappen te snel; de dump bevatte al een lege tabel. | Opnieuw met `kubectl wait` en testdata. |
| Verkeerde databankgebruiker in het back-upscript | Voorbeeldnaam kwam niet overeen met mijn chart. | Aangepast aan de waarde in `values.yaml`. |
| ArgoCD stuurde na uitloggen naar `argocd.example.com` | `url` in `argocd-cm` stond nog op de standaardwaarde; `server.ingress.hostname` regelt enkel de ingress. | `global.domain` en `configs.cm.url` in `argocd/values.yaml` gezet en `helm upgrade` uitgevoerd. Eerst was de wijziging niet gecommit/gepusht, waardoor de upgrade niets veranderde. |
| `ComparisonError … nil pointer evaluating … storageSize` in ArgoCD | De values van de ArgoCD-installatie en die van de app (`helm/notes-app/values.yaml`) waren verwisseld, waardoor het `database:`-blok ontbrak. | `values.yaml` van de chart hersteld. Draaiende pods bleven onaangetast; enkel de volgende uitrol was geblokkeerd. Voortaan een chart eerst testen met `helm template`. |
| `node_modules` stond in git | Geen `.gitignore`; gevonden bij een controle van de historiek op secrets. | Uit git verwijderd en `.gitignore` toegevoegd. De oude commit blijft in de historiek, maar bevat geen geheimen. |
| Dev bleef op 1 replica en de oude image na de niveau 3-wijziging | In `values-dev.yaml` stond `replicaCount: 2` ingesprongen onder `ingress:`, waardoor Helm het negeerde, en `image.tag` ontbrak. | `replicaCount` en `image.tag` op het hoofdniveau gezet. Les: na een values-wijziging altijd `helm template ... \| grep replicas` of `kubectl get pods` nakijken. |
| Prod stond kort op de branch `niveau3` | Ik paste per vergissing de `TARGET REVISION` aan in `notes-prod` in plaats van in `notes-dev` (zelfde scherm, andere app). | Teruggezet op `main`; de PDB die in prod was aangemaakt handmatig verwijderd. Geen dataverlies: Postgres is niet geraakt. Les: de naam in de URL controleren vóór elke wijziging. |
| Eerste meting na de pod-delete bevatte 0 regels | De meetlus draaide niet toen ik de pod verwijderde; "0 fouten" bewees dus niets. | Meting herhaald, met controle dat de lus eerst regels schrijft (544 regels). |
| `kubectl delete pod pod/<naam>` gaf een fout | `-o name` geeft al `pod/<naam>` terug. | `kubectl delete -n dev $(kubectl get pod ... -o name \| head -1)`. |

**Niet gedaan:** Sealed Secrets/SOPS, monitoring met meldingen, Renovate/Image Updater, ArgoCD-SSO, en heel niveau 4 (CloudNativePG, Kyverno, chaos-test). **Wel gedaan uit niveau 3:** zero-downtime, met metingen voor en na.

**Verbeterpunten**
- De app draait nu met twee replicas, maar de databank blijft één pod: een herstart van Postgres is nog steeds een korte onderbreking.
- Het gelijktijdig verwijderen van alle app-pods geeft nog een korte storing (zie sectie 3b).
- Back-ups staan op dezelfde node als de databank (local-path). Voor echt gebruik: off-site opslag (S3/MinIO).
- Secrets worden op de server aangemaakt en zijn niet versleuteld in git.
- Dev en prod delen hetzelfde cluster en dezelfde node. Beide app-replicas staan dus op dezelfde node; bij het uitvallen van de node valt alles weg.
- ArgoCD gebruikt een lokaal admin-account. Beter: SSO via GitHub en het admin-account uitschakelen.

**Met meer tijd:** Sealed Secrets, back-ups naar object storage met retentie en een restore-test in een CronJob, een alert op `/health`, CloudNativePG met point-in-time-restore (dat lost ook de enkelvoudige databank op), een cluster met meerdere nodes en pod anti-affinity, en Kyverno-policies (geen root, altijd limits).

---

## 6. Antwoorden op de vragen

**Wat gebeurt er als de pod van de app crasht?**
De Deployment maakt automatisch een nieuwe pod; bij een falende liveness-probe herstart Kubernetes de container. Sinds niveau 3 draaien er twee replicas: de tweede pod blijft het verkeer afhandelen terwijl de eerste herstelt, en dat heb ik gemeten (0 foutcodes bij het verwijderen van één pod, tegenover 44 × 503 met één replica). De data staat in Postgres op een PVC en blijft behouden. Bij een mislukte *uitrol* (zoals mijn ontbrekende image) bleef de oude pod gewoon draaien, omdat een rolling update de oude pod pas verwijdert als de nieuwe `Ready` is.

**Wat gebeurt er als de server herstart?**
k3s draait als systemd-service en start vanzelf. Daarna starten alle pods opnieuw en wordt de PVC opnieuw gekoppeld, dus de data blijft. Omdat dit een cluster met één node is, is de site tijdens de herstart wel even onbereikbaar: de twee replicas staan op dezelfde node en helpen daar niet tegen. Certificaten en secrets staan in het cluster en blijven behouden. ArgoCD vergelijkt daarna weer met git (dev herstelt zichzelf, prod toont `OutOfSync` als er iets afwijkt). De firewallregels en automatische updates blijven actief.

**Wat gebeurt er als iemand het databankwachtwoord lekt?**
De databank is niet publiek bereikbaar (ClusterIP, firewall) en dankzij de NetworkPolicy kan enkel de app (en de back-upjobs) hem bereiken, dus een lek geeft op zich geen toegang van buitenaf. Toch roteer ik het meteen:
1. Nieuw wachtwoord in Postgres: `ALTER USER <DB_USER> WITH PASSWORD '<nieuw>';`
2. Secret `db-credentials` bijwerken in de betrokken namespace.
3. App herstarten: `kubectl rollout restart deployment/notes-app -n <ns>` (dankzij de rolling update zonder downtime).
Daarna kijk ik in de logs of het wachtwoord ergens misbruikt is. Met Sealed Secrets staat het versleuteld in git en is rotatie een commit.

---

## 7. AI-logboek

**Gebruikte tools:** Claude (via FordLLM) als assistent voor uitleg, YAML/Helm/Dockerfile-voorbeelden, de CI-workflow, de tests, de zero-downtime-configuratie en het debuggen van foutmeldingen en screenshots. GitHub Copilot draaide mee in VS Code.

**Waarvoor:** het stappenplan voor niveau 2, de eerste versie van de workflow, ArgoCD-installatie en Applications, NetworkPolicy, Traefik-middleware, back-up-CronJob en restore-job, het opsplitsen van `app.js`/`index.js` met unit-tests, de rolling-update-instellingen, PDB en nette afsluiting voor niveau 3, de meetmethode, en het corrigeren van mijn spelling in deze README.

**Wat ik zelf nagekeken of aangepast heb**
- Alle commando's zelf uitgevoerd op de server en de uitvoer gecontroleerd (pods, certificaten, headers, NetworkPolicy-test, restore-bewijs).
- De labels, de databankgebruiker en de databanknaam afgestemd op mijn eigen chart.
- De tests lokaal laten draaien (`npm test`, 5 geslaagd) voor ik ze pushte.
- De CI-logs gelezen om te zien welke stap faalde en waarom.
- De git-historiek doorzocht op tokens, sleutels en persoonlijke gegevens, en de firewall van buitenaf getest.
- Het ArgoCD-admin-wachtwoord vervangen door een sterk wachtwoord, het initiële secret verwijderd en de shell-geschiedenis opgeruimd.
- Fouten in ArgoCD (`ComparisonError`, verkeerde `url`) zelf teruggebracht tot een verkeerd values-bestand of een niet-gepushte wijziging en hersteld.
- Bij zero-downtime eerst twee baselines gemeten vóór ik iets wijzigde, en de metingen na de wijziging zelf herhaald. Een meting met een lege log herkende ik als waardeloos en deed ik opnieuw.
- Zelf gezien dat dev na de wijziging nog 1 replica en de oude image had, en de oorzaak (verkeerd ingesprongen `replicaCount` in `values-dev.yaml`) in het bestand teruggevonden.
- Zelf opgemerkt dat ik in ArgoCD per vergissing prod had aangepast, en dat hersteld en gecontroleerd (pods, PDB, `/health`).

**Waar de AI het mis had**
1. Gaf een Trivy-action-tag (`0.28.0`) die niet meer bestond na hun hernoeming naar `v…`-tags.
2. Gaf een Dockerfile-voorbeeld dat enkel `index.js` kopieerde, terwijl de app inmiddels uit twee bestanden bestond.
3. Gebruikte in de back-up- en restore-voorbeelden een andere databankgebruiker dan die in mijn chart.
4. Het eerste restore-testscript wachtte niet op de back-up, waardoor het bewijs niets waard was.
5. Had niet voorzien dat de PVC van de back-up `Pending` blijft en ArgoCD op `Progressing` houdt.
6. De oorzaak van de `Connection refused` bij nieuwe job-pods is een aanname; ik heb niet bewezen dat het de NetworkPolicy is.
7. Dacht dat een bcrypt-hash leeg was na een mislukt commando, terwijl hij wel gelukt was; ik heb dat daarna gecontroleerd met `echo`.
8. De uitleg over welk values-bestand aangepast moest worden (ArgoCD of de app) was niet eenduidig, waardoor de twee bestanden verwisseld raakten.
9. Bij zero-downtime gaf de AI een `kubectl delete pod`-commando met een dubbele resource-aanduiding (`pod pod/<naam>`), dat een fout gaf, en suggereerde eerst `kubectl delete pod -l app=notes-app` als "de" test, terwijl dat beide pods tegelijk verwijdert en dus geen eerlijke vergelijking met de baseline is. Ik heb dat gesplitst in "één pod" en "alle pods".
