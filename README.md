# Stage-opdracht DevOps – Happy2Assist (Notes-app)

- **Live (prod):** https://ilya.stage.happy2assist.be
- **Live (dev):** https://dev.ilya.stage.happy2assist.be
- **Repository:** https://github.com/IlyaTrips/Happy2assist-stage-opdracht
- **Behaald niveau:** Niveau 2 (niveau 1 en 2 volledig; niveau 3 en 4 niet gedaan)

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
|   notes-app --NetworkPolicy--> postgres  idem                                    |
|   CronJob pg-backup (eigen PVC)          idem                                    |
|                                                                                  |
|   namespace argocd:  Application notes-dev (auto sync)                           |
|                      Application notes-prod (enkel manuele sync)                 |
+----------------------------------------------------------------------------------+
```

### Repo-indeling

```
.github/workflows/ci.yml        CI: test, build, smoke test, Trivy, push op tag
app/                            Node.js-app (app.js = routes, index.js = start), tests, Dockerfile
helm/notes-app/                 Helm-chart (app, postgres, ingress, middlewares, networkpolicy, backup)
  values.yaml                   standaardwaarden
  values-dev.yaml               host voor dev
  values-prod.yaml              host voor prod
argocd/                         ArgoCD-config (values voor installatie + 2 Applications)
docs/restore-job.yaml           Job om een back-up terug te zetten (manueel toegepast)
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
Pas `values-dev.yaml` en `values-prod.yaml` aan met je eigen `<DOMEIN>`.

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
kubectl get pods,pvc,ingress,certificate -n dev
kubectl get pods,pvc,ingress,certificate -n prod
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
2. Tag maken: `git tag v0.2.1 && git push origin v0.2.1` en wachten tot het image in ghcr.io staat.
3. `image.tag` in `helm/notes-app/values.yaml` aanpassen, committen en pushen.
4. ArgoCD ziet de wijziging: dev wordt vanzelf bijgewerkt, prod staat op *OutOfSync* tot er manueel gesynct wordt.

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

## 3. Wat er in de chart zit (niveau 2)

| Onderdeel | Bestand | Wat het doet |
| --- | --- | --- |
| Per-omgeving config | `values-dev.yaml`, `values-prod.yaml` | Alleen de host verschilt; de rest komt uit `values.yaml`. |
| Ingress + redirect | `templates/ingress.yaml` | TLS via cert-manager, `redirect-https`-middleware (308). |
| Security headers | `templates/middleware-headers.yaml` | Traefik-middleware: CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy. |
| NetworkPolicy | `templates/networkpolicy.yaml` | Enkel de app en de back-upjobs bereiken Postgres op 5432. |
| Back-up | `templates/backup.yaml` | PVC + CronJob met `pg_dump`. |
| Probes en resources | `templates/deployment.yaml` | Readiness/liveness op `/health`, requests en limits. |

**NetworkPolicy getest:** een tijdelijke pod in `dev` kreeg geen verbinding met Postgres, terwijl de app normaal werkte.

**Firewall getest van buitenaf:** enkel 22, 80 en 443 zijn bereikbaar; 6443 (Kubernetes-API), 10250 (kubelet) en 5432 (Postgres) zijn geblokkeerd door UFW. De Kubernetes-API is dus alleen via SSH op de server te gebruiken.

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
- **Secrets op de server gegenereerd:** nooit in git. Voor een echte klant zou ik Sealed Secrets of SOPS gebruiken (niveau 3, niet gedaan).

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

**Niet gedaan (niveau 3 en 4):** Sealed Secrets/SOPS, monitoring met meldingen, Renovate, zero-downtime-aantoning met meerdere replicas, ArgoCD-SSO, CloudNativePG, Kyverno, chaos-test.

**Verbeterpunten**
- Eén replica van app en databank: een pod-herstart betekent korte downtime.
- Back-ups staan op dezelfde node als de databank (local-path). Voor echt gebruik: off-site opslag (S3/MinIO).
- Secrets worden op de server aangemaakt en zijn niet versleuteld in git.
- Dev en prod delen hetzelfde cluster en dezelfde node.
- ArgoCD gebruikt een lokaal admin-account. Beter: SSO via GitHub en het admin-account uitschakelen (niveau 3).

**Met meer tijd:** Sealed Secrets, back-ups naar object storage met retentie en een restore-test in een CronJob, meerdere replicas met een PodDisruptionBudget, een alert op `/health`, CloudNativePG met point-in-time-restore, en Kyverno-policies (geen root, altijd limits).

---

## 6. Antwoorden op de vragen

**Wat gebeurt er als de pod van de app crasht?**
De Deployment maakt automatisch een nieuwe pod; bij een falende liveness-probe herstart Kubernetes de container. De data staat in Postgres op een PVC en blijft behouden. Omdat er één replica is, is de app kort onbereikbaar. Bij een mislukte *uitrol* (zoals mijn ontbrekende image) bleef de oude pod gewoon draaien, omdat een rolling update de oude pod pas verwijdert als de nieuwe `Ready` is.

**Wat gebeurt er als de server herstart?**
k3s draait als systemd-service en start vanzelf. Daarna starten alle pods opnieuw en wordt de PVC opnieuw gekoppeld, dus de data blijft. Certificaten en secrets staan in het cluster en blijven behouden. ArgoCD vergelijkt daarna weer met git (dev herstelt zichzelf, prod toont `OutOfSync` als er iets afwijkt). De firewallregels en automatische updates blijven actief.

**Wat gebeurt er als iemand het databankwachtwoord lekt?**
De databank is niet publiek bereikbaar (ClusterIP, firewall) en dankzij de NetworkPolicy kan enkel de app (en de back-upjobs) hem bereiken, dus een lek geeft op zich geen toegang van buitenaf. Toch roteer ik het meteen:
1. Nieuw wachtwoord in Postgres: `ALTER USER <DB_USER> WITH PASSWORD '<nieuw>';`
2. Secret `db-credentials` bijwerken in de betrokken namespace.
3. App herstarten: `kubectl rollout restart deployment/notes-app -n <ns>`.
Daarna kijk ik in de logs of het wachtwoord ergens misbruikt is. Met Sealed Secrets (niveau 3) staat het versleuteld in git en is rotatie een commit.

---

## 7. AI-logboek

**Gebruikte tools:** Claude (via FordLLM) als assistent voor uitleg, YAML/Helm/Dockerfile-voorbeelden, de CI-workflow, de tests en het debuggen van foutmeldingen en screenshots. GitHub Copilot draaide mee in VS Code.

**Waarvoor:** het stappenplan voor niveau 2, de eerste versie van de workflow, ArgoCD-installatie en Applications, NetworkPolicy, Traefik-middleware, back-up-CronJob en restore-job, het opsplitsen van `app.js`/`index.js` met unit-tests, en het corrigeren van spelling in deze README.

**Wat ik zelf nagekeken of aangepast heb**
- Alle commando's zelf uitgevoerd op de server en de uitvoer gecontroleerd (pods, certificaten, headers, NetworkPolicy-test, restore-bewijs).
- De labels, de databankgebruiker en de databanknaam afgestemd op mijn eigen chart.
- De tests lokaal laten draaien (`npm test`, 5 geslaagd) voor ik ze pushte.
- De CI-logs gelezen om te zien welke stap faalde en waarom.
- De git-historiek doorzocht op tokens, sleutels en persoonlijke gegevens, en de firewall van buitenaf getest.
- Het ArgoCD-admin-wachtwoord vervangen door een sterk wachtwoord, het initiële secret verwijderd en de shell-geschiedenis opgeruimd.
- Fouten in ArgoCD (`ComparisonError`, verkeerde `url`) zelf teruggebracht tot een verkeerd values-bestand of een niet-gepushte wijziging en hersteld.

**Waar de AI het mis had**
1. Gaf een Trivy-action-tag (`0.28.0`) die niet meer bestond na hun hernoeming naar `v…`-tags.
2. Gaf een Dockerfile-voorbeeld dat enkel `index.js` kopieerde, terwijl de app inmiddels uit twee bestanden bestond.
3. Gebruikte in de back-up- en restore-voorbeelden een andere databankgebruiker dan die in mijn chart.
4. Het eerste restore-testscript wachtte niet op de back-up, waardoor het bewijs niets waard was.
5. Had niet voorzien dat de PVC van de back-up `Pending` blijft en ArgoCD op `Progressing` houdt.
6. De oorzaak van de `Connection refused` bij nieuwe job-pods is een aanname; ik heb niet bewezen dat het de NetworkPolicy is.
7. Dacht dat een bcrypt-hash leeg was na een mislukt commando, terwijl hij wel gelukt was; ik heb dat daarna gecontroleerd met `echo`.
8. De uitleg over welk values-bestand aangepast moest worden (ArgoCD of de app) was niet eenduidig, waardoor de twee bestanden verwisseld raakten.
