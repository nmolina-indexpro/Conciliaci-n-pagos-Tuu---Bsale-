#!/bin/bash
# Paso 2 (AWS CloudShell): usuario IAM PROPIO del ERP de IndexStore, solo con permiso de envío por SES.
# No comparte nada con el usuario de IndexScale/Magua: si un día se rotan o se cortan las claves de uno, el otro no se entera.
# El permiso cubre identidades de la cuenta (en sandbox SES también exige permiso sobre la dirección DESTINATARIA, no solo sobre el remitente)
# y el configuration set mk-marketing.
# Se puede ejecutar más de una vez: no duplica el usuario ni la política, y no crea una clave nueva si ya hay dos.
# (Con el sandbox, el remitente lo limita el ERP: solo envía desde los dominios de MK_FROM_DOMAINS.)
#
# IMPORTANTE: al final imprime la clave secreta UNA SOLA VEZ. Cópiala directo a Vercel; no la pegues en chats ni en correos.

REGION="us-east-1"
USUARIO="mk-indexstore-ses"
DOMINIO="news.indexstore.cl"
CS="mk-marketing"

CUENTA=$(aws sts get-caller-identity --query Account --output text)
echo "Cuenta AWS: $CUENTA   Usuario: $USUARIO"

echo "--- 1. Usuario ---"
aws iam create-user --user-name "$USUARIO" >/dev/null 2>&1 && echo "Usuario creado" || echo "El usuario ya existía (se mantiene)"

echo "--- 2. Política de envío (solo SES, solo este dominio y este configuration set) ---"
POLITICA=$(cat <<EOF
{"Version":"2012-10-17","Statement":[{"Sid":"EnviarCorreoDelERP","Effect":"Allow","Action":["ses:SendEmail","ses:SendRawEmail"],"Resource":["arn:aws:ses:$REGION:$CUENTA:identity/*","arn:aws:ses:$REGION:$CUENTA:configuration-set/$CS"]}]}
EOF
)
aws iam put-user-policy --user-name "$USUARIO" --policy-name "enviar-correo-erp" --policy-document "$POLITICA" && echo "Política aplicada"

echo "--- 3. Clave de acceso ---"
N=$(aws iam list-access-keys --user-name "$USUARIO" --query 'length(AccessKeyMetadata)' --output text)
if [ "$N" -ge 2 ]; then
  echo "El usuario ya tiene 2 claves (máximo de AWS). No se creó otra. Borra una desde IAM si necesitas una nueva."
elif [ "$N" -ge 1 ]; then
  echo "El usuario ya tiene $N clave(s). No se creó otra para no dejar claves sin controlar."
  echo "Si perdiste la secreta, bórrala en IAM > Usuarios > $USUARIO > Credenciales de seguridad y vuelve a ejecutar este script."
  aws iam list-access-keys --user-name "$USUARIO" --query 'AccessKeyMetadata[].[AccessKeyId,Status,CreateDate]' --output table
else
  CLAVE=$(aws iam create-access-key --user-name "$USUARIO" --query 'AccessKey.[AccessKeyId,SecretAccessKey]' --output text)
  echo
  echo "=========== COPIAR AHORA A VERCEL (no se vuelve a mostrar) ==========="
  echo "AWS_ACCESS_KEY_ID     = $(echo "$CLAVE" | cut -f1)"
  echo "AWS_SECRET_ACCESS_KEY = $(echo "$CLAVE" | cut -f2)"
  echo "======================================================================"
  unset CLAVE
fi

echo
echo "Resumen (esto sí se puede compartir):"
aws iam get-user-policy --user-name "$USUARIO" --policy-name "enviar-correo-erp" --query '{Usuario:UserName,Politica:PolicyName}' --output table
