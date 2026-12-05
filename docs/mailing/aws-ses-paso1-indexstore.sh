#!/bin/bash
# Paso 1 (AWS CloudShell) del Mailing del ERP de IndexStore (erp.indexstore.cl).
# Es el paralelo del script de Magua en indexscale-clientes: misma cuenta de AWS y mismo motor,
# pero identidad de dominio, configuration set y tema SNS PROPIOS, para no mezclar los eventos
# (rebotes, quejas, aperturas) de un cliente con los del otro. Se puede ejecutar más de una vez.
# No imprime ninguna clave secreta: el resultado se puede copiar y compartir.

REGION="us-east-1"
DOMINIO="news.indexstore.cl"                  # subdominio solo para correos masivos
CS="mk-marketing"                             # configuration set del ERP (variable SES_CONFIGURATION_SET)
TEMA="mk-eventos-ses-indexstore"              # tema SNS propio del ERP (distinto del de IndexScale/Magua)
WEBHOOK="https://erp.indexstore.cl/api/negocio?recurso=mk-webhook-ses"

CUENTA=$(aws sts get-caller-identity --query Account --output text)
echo "Cuenta AWS: $CUENTA   Región: $REGION   Dominio: $DOMINIO"

echo "--- 1. Identidad del dominio (DKIM) ---"
aws sesv2 create-email-identity --region "$REGION" --email-identity "$DOMINIO" >/dev/null 2>&1 \
  && echo "Identidad creada" || echo "La identidad ya existía (se mantiene)"

echo "--- 2. MAIL FROM propio ---"
aws sesv2 put-email-identity-mail-from-attributes --region "$REGION" --email-identity "$DOMINIO" \
  --mail-from-domain "bounce.$DOMINIO" --behavior-on-mx-failure USE_DEFAULT_VALUE && echo "MAIL FROM: bounce.$DOMINIO"

echo "--- 3. Configuration set ---"
aws sesv2 create-configuration-set --region "$REGION" --configuration-set-name "$CS" \
  --sending-options SendingEnabled=true --reputation-options ReputationMetricsEnabled=true >/dev/null 2>&1 \
  && echo "Configuration set creado: $CS" || echo "El configuration set ya existía (se mantiene)"

echo "--- 4. Tema SNS para los eventos ---"
TOPIC_ARN=$(aws sns create-topic --region "$REGION" --name "$TEMA" --query TopicArn --output text)
POLITICA=$(cat <<EOF
{"Version":"2012-10-17","Statement":[{"Sid":"PermitirSES","Effect":"Allow","Principal":{"Service":"ses.amazonaws.com"},"Action":"sns:Publish","Resource":"$TOPIC_ARN","Condition":{"StringEquals":{"AWS:SourceAccount":"$CUENTA"}}}]}
EOF
)
aws sns set-topic-attributes --region "$REGION" --topic-arn "$TOPIC_ARN" --attribute-name Policy --attribute-value "$POLITICA" && echo "Tema listo: $TOPIC_ARN"

echo "--- 5. Eventos del configuration set hacia el tema ---"
DESTINO=$(cat <<EOF
{"Enabled":true,"MatchingEventTypes":["SEND","DELIVERY","BOUNCE","COMPLAINT","OPEN","CLICK","REJECT","RENDERING_FAILURE","DELIVERY_DELAY"],"SnsDestination":{"TopicArn":"$TOPIC_ARN"}}
EOF
)
aws sesv2 create-configuration-set-event-destination --region "$REGION" --configuration-set-name "$CS" \
  --event-destination-name "erp-sns" --event-destination "$DESTINO" >/dev/null 2>&1 \
  && echo "Destino de eventos creado" || echo "El destino de eventos ya existía (se mantiene)"

echo "--- 6. Suscripción del tema al webhook del ERP ---"
aws sns subscribe --region "$REGION" --topic-arn "$TOPIC_ARN" --protocol https --notification-endpoint "$WEBHOOK" \
  --query SubscriptionArn --output text && echo "Suscripción pedida: el webhook del ERP la confirma solo (verifica la firma de SNS)"

echo
echo "=============== RESULTADO (se puede copiar) ==============="
echo "Cuenta AWS: $CUENTA"
echo "Variables para Vercel (proyecto del ERP):"
echo "  AWS_REGION = $REGION"
echo "  SES_CONFIGURATION_SET = $CS"
echo "  MK_SNS_TOPIC_ARN = $TOPIC_ARN"
echo "  MK_FROM_DOMAINS = $DOMINIO"
echo "Acceso a producción de SES (si ProduccionHabilitada es False, pedir salida del sandbox):"
aws sesv2 get-account --region "$REGION" --query '{ProduccionHabilitada:ProductionAccessEnabled,LimiteDiario:SendQuota.Max24HourSend,PorSegundo:SendQuota.MaxSendRate}' --output table
echo
echo "REGISTROS DNS que hay que publicar en el DNS de indexstore.cl:"
for t in $(aws sesv2 get-email-identity --region "$REGION" --email-identity "$DOMINIO" --query 'DkimAttributes.Tokens' --output text); do
  echo "  CNAME  ${t}._domainkey.${DOMINIO}   ->   ${t}.dkim.amazonses.com"
done
echo "  MX     bounce.${DOMINIO}   prioridad 10   ->   feedback-smtp.${REGION}.amazonses.com"
echo "  TXT    bounce.${DOMINIO}   ->   \"v=spf1 include:amazonses.com ~all\""
echo "  TXT    _dmarc.${DOMINIO}   ->   \"v=DMARC1; p=none;\""
echo "Estado de verificación:"
aws sesv2 get-email-identity --region "$REGION" --email-identity "$DOMINIO" --query '{VerificadaParaEnviar:VerifiedForSendingStatus,DKIM:DkimAttributes.Status,MailFrom:MailFromAttributes.MailFromDomainStatus}' --output table
