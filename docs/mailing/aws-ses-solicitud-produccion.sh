#!/bin/bash
# Pide la salida del sandbox de SES (acceso a produccion) por API, en AWS CloudShell. Equivale al formulario Request production access.
# La consola de AWS no se puede automatizar desde el navegador de Claude, por eso se hace por CloudShell.

read -r -d '' DESCRIPCION <<'TEXTO_SOLICITUD'
IndexStore (indexstore.cl) is a Chilean retailer and technical service shop in Santiago that sells laptop parts (chargers, batteries, screens, keyboards) and repair services to consumers and small businesses. We are moving our email marketing from Zoho Campaigns (where we have sent newsletters since 2019) to Amazon SES, using our own internal system that calls the SES API.

What we send: promotional newsletters and offers about our products and services (about 2 to 4 campaigns per month), only to people who are our customers or who contacted us or subscribed through our store, quotes or forms. We do not buy, rent or scrape lists. Volume: about 90,000 to 130,000 emails per month in total. We will start with small batches (about 1,000 per send) and increase gradually, monitoring bounces and complaints before each increase.

Sending identity: we send from news.indexstore.cl (a subdomain dedicated to marketing), verified in SES with Easy DKIM and a custom MAIL FROM domain (bounce.news.indexstore.cl) with SPF, and a DMARC record. Region: us-east-1. We use a configuration set that publishes SEND, DELIVERY, BOUNCE, COMPLAINT, OPEN and CLICK events to an SNS topic that is subscribed to an HTTPS endpoint in our system.

How we handle bounces and complaints: our system processes every event in near real time. Hard bounces and complaints are added automatically to a global suppression list, and we never email those addresses again. Before migrating we imported our full suppression history from Zoho Campaigns: more than 82,000 addresses (unsubscribed, hard-bounced and invalid), and we remove them from every audience before each send. Each campaign pauses automatically if the bounce rate goes above 5% or the complaint rate above 0.1% (after at least 200 sends), so we can investigate before sending more.

Unsubscribe: every email has a visible unsubscribe link in the footer and the List-Unsubscribe and List-Unsubscribe-Post (one-click, RFC 8058) headers. Unsubscribes are processed immediately and the address is excluded from all future campaigns. Each email also includes our company name, physical address (La Concepcion 81, Oficina 1904, Providencia, Santiago, Chile) and a notice that it is promotional, as required by Chilean law (Ley 19.496). We use a real reply-to address that our team monitors.

Testing already done: in the SES sandbox we sent test messages to our own addresses at Gmail, Hotmail/Outlook and our corporate domains; SPF, DKIM and DMARC all pass and messages reach the inbox.

Thank you for reviewing our request.
TEXTO_SOLICITUD

aws sesv2 put-account-details --region us-east-1 --production-access-enabled --mail-type MARKETING --website-url https://www.indexstore.cl --use-case-description "$DESCRIPCION" --contact-language EN && echo "Solicitud enviada a AWS (respuesta en ~24 h)."

echo
aws sesv2 get-account --region us-east-1 --query '{ProduccionHabilitada:ProductionAccessEnabled,Detalles:Details.ReviewDetails}' --output json
