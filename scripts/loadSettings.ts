/**
 * Copies the settings from local.settings.json into process.env.
 *
 * Import this FIRST in a script, before any app module: the app modules read
 * their settings (thresholds, keys) from process.env when they load, and
 * imports run in the order they are written.
 */
import fs from 'node:fs';
import path from 'node:path';

const settings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'local.settings.json'), 'utf8'));
Object.assign(process.env, settings.Values);
