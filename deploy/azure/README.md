# Úložiště reportů a monitoring pilotu

Šablona `pilot-observability.bicep` cílí do skupiny `rg-auraguard-pilot`.
Přidává instanci StorageV2 s kontejnerem `reports`, Log Analytics workspace a
Application Insights. Prostředky používají oblast Sweden Central.

Reporty vyžadují přístup přes Microsoft Entra ID. Sdílené klíče a anonymní
přístup k objektům jsou vypnuté. Smazaný objekt nebo kontejner lze obnovit po
dobu 14 dní. Automatické mazání aktivních reportů se zavede až podle dohodnuté
doby uchování. Log Analytics má výchozí retenci 30 dní a denní limit příjmu
1 GB. Limit příjmu dat není rozpočtový limit.

Náhled před nasazením:

```sh
az deployment group what-if \
  --resource-group rg-auraguard-pilot \
  --template-file deploy/azure/pilot-observability.bicep
```

Po vytvoření prostředků bude potřeba připojit aplikaci. Spravovaná identita
pilotu bude potřebovat oprávnění k objektům v kontejneru `reports` a k odesílání
telemetrie do Application Insights. Telemetrie má obsahovat typ a trvání testu
a jeho stav. Citlivé parametry URL, těla požadavků a obsah e-mailů se do ní
nezahrnují.

## Napojení pilotní aplikace

Pilot používá systémovou spravovanou identitu VM. Má roli Storage Blob Data
Contributor na kontejneru `reports` a Monitoring Metrics Publisher na instanci
Application Insights. Hostitelská služba `nexussync-azure-identity.service`
zpřístupňuje aplikaci dvě povolená cílová rozhraní přes Unix socket
`/run/nexussync-azure/identity.sock`. Pilot připojuje adresář socketu pouze
pro čtení. Služba `nexussync-docker-imds.service` blokuje přímé spojení z
Docker bridge sítí na Azure Instance Metadata Service.

Na pilotu jsou proměnné pro Azure oddělené v `.env.assurance.azure` mimo
zdrojový strom. Při exportu PDF spisu aplikace ukládá kopii do soukromého
kontejneru pod náhodným identifikátorem. Při výpadku archivu se PDF stále
stáhne a odpověď obsahuje hlavičku `X-Report-Archive-Status: unavailable`.
Archiv v současnosti nemá uživatelské rozhraní pro procházení reportů.

Application Insights dostává výslovně vytvářené údaje o době trvání exportu
a vybraných auditů, jejich typu a výsledném stavu. Odchozí URL, těla požadavků,
e-maily a identifikátory databázových záznamů se do těchto měření nepřidávají.
