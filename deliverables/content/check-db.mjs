import sqlite3 from 'sqlite3';
const path = require('path');
const dbPath = path.join(__dirname, '../../data/navhub.db');
console.log('Checking DB at:', dbPath);
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Error opening DB:', err);
    process.exit(1);
  }
});

db.serialize(() => {
  console.log('DB file exists');
  db.each('SELECT name FROM sqlite_master WHERE type="table"', (err, row) => {
    if (err) {
      console.error('Error listing tables:', err);
    } else {
      console.log('Table:', row.name);
    }
  }, () => {
    db.close();
    console.log('Done');
  });
});