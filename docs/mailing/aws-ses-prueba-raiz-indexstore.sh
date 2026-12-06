#!/bin/bash
# Prueba de entregabilidad (AWS CloudShell): verifica el dominio raíz indexstore.cl en SES (Easy DKIM) para comparar
# un envío desde tienda@indexstore.cl contra el del subdominio news.indexstore.cl. NO cambia los envíos reales:
# el ERP sigue enviando desde news.indexstore.cl mientras MK_FROM_DOMAINS no incluya indexstore.cl.
# No usa MAIL FROM propio: el DMARC pasa por la alineación del DKIM. Se puede ejecutar más de una vez. No imprime claves secretas.

REGION="us-east-1"
DOMINIO="indexstore.cl"

aws sesv2 create-email-identity --region "$REGION" --email-identity "$DOMINIO" >/dev/null 2>&1 \
  && echo "Identidad creada: $DOMINIO" || echo "La identidad ya existía (se mantiene)"

echo
echo "REGISTROS DNS (CNAME) para indexstore.cl:"
for t in $(aws sesv2 get-email-identity --region "$REGION" --email-identity "$DOMINIO" --query 'DkimAttributes.Tokens' --output text); do
  echo "${t}._domainkey.${DOMINIO}   ->   ${t}.dkim.amazonses.com"
done
echo
echo "Estado de verificación:"
aws sesv2 get-email-identity --region "$REGION" --email-identity "$DOMINIO" --query '{VerificadaParaEnviar:VerifiedForSendingStatus,DKIM:DkimAttributes.Status}' --output table
