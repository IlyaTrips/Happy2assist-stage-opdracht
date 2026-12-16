# Stage-opdracht DevOps – Happy2Assist (Notes App)

Dit project bevat een eenvoudige Node.js notitie-app met een PostgreSQL-databank, gecontaineriseerd en uitgerold op een eigen Ubuntu 24.04-server met **k3s**, **Helm** en **cert-manager** (Let's Encrypt).

- **Live URL:** https://ilya.stage.happy2assist.be
- **Behaald niveau:** Niveau 1 *(in uitbreiding naar Niveau 2)*

---

## Architectuurschets

```text
Internet (HTTP:80 / HTTPS:443)
        │
        ▼
  [ UFW Firewall ] (enkel poort 22, 80, 443 open)
        │
        ▼
  [ Traefik Ingress ] ◄── [ cert-manager / Let's Encrypt ]
   (HTTP -> HTTPS redirect)
        │
        ▼
  [ Service: notes-app (poort 80 -> 3000) ]
        │
        ▼
  [ Pod: notes-app (Node.js, non-root) ]
        │  (DB credentials via Kubernetes Secret)
        ▼
  [ Service: postgres (poort 5432) ]
        │
        ▼
  [ Pod: postgres:16-alpine ] ──► [ PersistentVolumeClaim (1Gi) ]