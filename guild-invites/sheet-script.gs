/** @OnlyCurrentDoc */
// Receives the guild invites from your PC and keeps them in the tab "Invites" of this sheet.
// Whoever has this script's web address can add rows to that tab, so keep the address to yourself.
function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const invites = JSON.parse(e.postData.contents).invites.slice(0, 5000);
    const doc = SpreadsheetApp.getActiveSpreadsheet();
    let tab = doc.getSheetByName('Invites');
    if (!tab) {
      tab = doc.insertSheet('Invites', doc.getSheets().length);
      tab.getRange('A:C').setNumberFormat('@');   // plain text, so nothing is read as a formula
      tab.getRange(1, 1, 1, 3).setValues([['Member', 'Invited by', 'Date']]);
    }
    const key = r => r.join('\n');
    const have = new Set(tab.getDataRange().getDisplayValues().map(key));
    const rows = [];
    for (const x of invites) {
      const row = [x.member, x.by, x.date].map(v => String(v || '').slice(0, 60));
      if (!row[0] || !row[1] || have.has(key(row))) continue;
      have.add(key(row));
      rows.push(row);
    }
    if (rows.length) {
      const range = tab.getRange(tab.getLastRow() + 1, 1, rows.length, 3);
      range.setNumberFormat('@');
      range.setValues(rows);
    }
    return answer({ ok: true, added: rows.length });
  } catch (err) {
    return answer({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
function answer(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
