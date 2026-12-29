use chrono::{SecondsFormat, Utc};
use rusqlite::{params, Connection, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::path::Path;
use std::time::Duration;

pub const SCHEMA: i64 = 1;
pub const SUMMARY: &str = "id, titulo, projeto, criada_em, atualizada_em, revisao";

#[derive(Serialize)]
pub struct Summary {
    pub id: String,
    titulo: String,
    projeto: String,
    criada_em: String,
    pub atualizada_em: String,
    revisao: i64,
}

#[derive(Serialize)]
pub struct Conversation {
    #[serde(flatten)]
    summary: Summary,
    conteudo: Box<RawValue>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Put<'a> {
    pub titulo: String,
    pub projeto: String,
    pub revisao: i64,
    #[serde(borrow)]
    pub conteudo: &'a RawValue,
}

#[derive(Serialize)]
pub struct Saved {
    revisao: i64,
    atualizada_em: String,
}

pub enum PutResult {
    Saved(Saved),
    Conflict(i64),
    Missing,
}

pub fn connect(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(2))?;
    db.execute_batch(
        "PRAGMA synchronous=FULL;
         PRAGMA foreign_keys=ON;",
    )?;
    Ok(db)
}

pub fn migrate(db: &mut Connection) -> rusqlite::Result<()> {
    // Check before enabling WAL to avoid altering a database from a newer server.
    check_version(db)?;
    let mode: String = db.query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(rusqlite::Error::InvalidQuery);
    }

    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if check_version(&tx)? == 0 {
        tx.execute_batch(
            "CREATE TABLE conversas (
                id TEXT PRIMARY KEY NOT NULL,
                titulo TEXT NOT NULL,
                projeto TEXT NOT NULL,
                criada_em TEXT NOT NULL,
                atualizada_em TEXT NOT NULL,
                revisao INTEGER NOT NULL CHECK (revisao > 0),
                conteudo TEXT NOT NULL
             );
             CREATE INDEX conversas_ordem ON conversas (atualizada_em DESC, id DESC);
             PRAGMA user_version=1;",
        )?;
    }
    // Only adds a table, so user_version stays: an older release must still open this file after a rollback.
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS cofre (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            version INTEGER NOT NULL CHECK (version >= 0),
            block TEXT NOT NULL CHECK (length(CAST(block AS BLOB)) <= 262144)
         );
         INSERT OR IGNORE INTO cofre VALUES (1, 0, '');",
    )?;
    tx.commit()
}

fn check_version(db: &Connection) -> rusqlite::Result<i64> {
    let version = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if !(0..=SCHEMA).contains(&version) {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(version)
}

pub fn checkpoint(db: &Connection) -> rusqlite::Result<()> {
    let busy: i64 = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))?;
    if busy != 0 {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(())
}

fn summary(row: &Row<'_>) -> rusqlite::Result<Summary> {
    Ok(Summary {
        id: row.get(0)?,
        titulo: row.get(1)?,
        projeto: row.get(2)?,
        criada_em: row.get(3)?,
        atualizada_em: row.get(4)?,
        revisao: row.get(5)?,
    })
}

pub fn health(db: &Connection) -> rusqlite::Result<i64> {
    db.query_row("SELECT 1", [], |row| row.get(0))
}

pub fn list(
    db: &Connection,
    limit: usize,
    before: Option<(&str, &str)>,
) -> rusqlite::Result<Vec<Summary>> {
    let order = "ORDER BY atualizada_em DESC, id DESC LIMIT ?1";
    let mut rows = Vec::with_capacity(limit);
    if let Some((timestamp, id)) = before {
        let mut statement = db.prepare_cached(&format!(
            "SELECT {SUMMARY} FROM conversas WHERE (atualizada_em, id) < (?2, ?3) {order}"
        ))?;
        for row in statement.query_map(params![limit as i64, timestamp, id], summary)? {
            rows.push(row?);
        }
    } else {
        let mut statement =
            db.prepare_cached(&format!("SELECT {SUMMARY} FROM conversas {order}"))?;
        for row in statement.query_map([limit as i64], summary)? {
            rows.push(row?);
        }
    }
    Ok(rows)
}

pub fn get(db: &Connection, id: &str) -> rusqlite::Result<Option<Conversation>> {
    use rusqlite::OptionalExtension;

    db.query_row(
        &format!("SELECT {SUMMARY}, conteudo FROM conversas WHERE id = ?1"),
        [id],
        |row| {
            let stored: String = row.get(6)?;
            let conteudo = RawValue::from_string(stored).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    6,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
            Ok(Conversation {
                summary: summary(row)?,
                conteudo,
            })
        },
    )
    .optional()
}

pub fn put(db: &mut Connection, id: &str, body: Put<'_>) -> rusqlite::Result<PutResult> {
    use rusqlite::OptionalExtension;

    let content = body.conteudo.get();
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current = tx
        .query_row(
            "SELECT revisao, atualizada_em, titulo = ?2 AND projeto = ?3 AND conteudo = ?4
             FROM conversas WHERE id = ?1",
            params![id, body.titulo, body.projeto, content],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, bool>(2)?,
                ))
            },
        )
        .optional()?;

    let now = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let revisao = if let Some((revision, updated, same_body)) = current {
        if revision != body.revisao {
            return if revision.checked_sub(1) == Some(body.revisao) && same_body {
                Ok(PutResult::Saved(Saved {
                    revisao: revision,
                    atualizada_em: updated,
                }))
            } else {
                Ok(PutResult::Conflict(revision))
            };
        }

        let next = revision
            .checked_add(1)
            .ok_or(rusqlite::Error::InvalidQuery)?;
        tx.execute(
            "UPDATE conversas
             SET titulo=?2, projeto=?3, conteudo=?4, atualizada_em=?5, revisao=?6
             WHERE id=?1",
            params![id, body.titulo, body.projeto, content, now, next],
        )?;
        next
    } else {
        if body.revisao != 0 {
            return Ok(PutResult::Missing);
        }
        tx.execute(
            "INSERT INTO conversas (id, titulo, projeto, conteudo, criada_em, atualizada_em, revisao)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5, 1)",
            params![id, body.titulo, body.projeto, content, now],
        )?;
        1
    };
    tx.commit()?;
    Ok(PutResult::Saved(Saved {
        revisao,
        atualizada_em: now,
    }))
}

pub fn delete(db: &Connection, id: &str) -> rusqlite::Result<()> {
    db.execute("DELETE FROM conversas WHERE id = ?1", [id])?;
    Ok(())
}

#[derive(Deserialize, Serialize)]
pub struct Vault {
    pub version: i64,
    pub block: String,
}

pub fn vault(db: &Connection) -> rusqlite::Result<Vault> {
    db.query_row("SELECT version, block FROM cofre WHERE id=1", [], |row| {
        Ok(Vault {
            version: row.get(0)?,
            block: row.get(1)?,
        })
    })
}

pub fn save_vault(db: &Connection, snapshot: &Vault) -> rusqlite::Result<bool> {
    db.execute(
        "UPDATE cofre SET version=version+1, block=?1 WHERE id=1 AND version=?2",
        params![snapshot.block, snapshot.version],
    )
    .map(|changed| changed == 1)
}
