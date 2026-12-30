// Generated list of every area file. Add a new area file here (keep the alphabetical order).
import { logShare } from './log-share';
import { passkeys } from './passkeys';
import { permissions } from './permissions';
import { roles } from './roles';
import { scheduleSteps } from './schedule-steps';
import type { Lang } from '../area';
import { fileCopies } from './file-copies';
import { addressCard } from './address-card';
import { adminsPage } from './admins-page';
import { alertEvents } from './alert-events';
import { alertsLib } from './alerts-lib';
import { alertsPage } from './alerts-page';
import { apiLib } from './api-lib';
import { auditLib } from './audit-lib';
import { auditPage } from './audit-page';
import { backups } from './backups';
import { bulk } from './bulk';
import { bulkSendDialog } from './bulk-send-dialog';
import { cloneDialog } from './clone-dialog';
import { codeEditor } from './code-editor';
import { configTab } from './config-tab';
import { consoleTab } from './console-tab';
import { databasesLib } from './databases-lib';
import { dbCommon } from './db-common';
import { dbConn } from './db-conn';
import { dbPages } from './db-pages';
import { destinations } from './destinations';
import { detectedPorts } from './detected-ports';
import { deviceLib } from './device-lib';
import { diskCard } from './disk-card';
import { environmentCard } from './environment-card';
import { filesLib } from './files-lib';
import { filesTab } from './files-tab';
import { healthCard } from './health-card';
import { healthPage } from './health-page';
import { icons } from './icons';
import { identityCard } from './identity-card';
import { importDialog } from './import-dialog';
import { installApp } from './install-app';
import { installCard } from './install-card';
import { ipPolicy } from './ip-policy';
import { javaLib } from './java-lib';
import { javaPage } from './java-page';
import { memorySettings } from './memory-settings';
import { modpackCard } from './modpack-card';
import { monitoringTab } from './monitoring-tab';
import { networkTab } from './network-tab';
import { networksPage } from './networks-page';
import { newServer } from './new-server';
import { nodeCard } from './node-card';
import { nodeChart } from './node-chart';
import { nodesPage } from './nodes-page';
import { notifUi } from './notif-ui';
import { notificationsPage } from './notifications-page';
import { palette } from './palette';
import { performanceCard } from './performance-card';
import { playersTab } from './players-tab';
import { pluginConfig } from './plugin-config';
import { pluginDetect } from './plugin-detect';
import { pluginProfiles } from './plugin-profiles';
import { pluginsLib } from './plugins-lib';
import { pluginsTab } from './plugins-tab';
import { properties } from './properties';
import { redisTabs } from './redis-tabs';
import { serverGrid } from './server-grid';
import { serverPage } from './server-page';
import { serverTab } from './server-tab';
import { serverView } from './server-view';
import { serversLib } from './servers-lib';
import { settingsPage } from './settings-page';
import { sftpCard } from './sftp-card';
import { shellLib } from './shell-lib';
import { shellTab } from './shell-tab';
import { shortcuts } from './shortcuts';
import { sqlTabs } from './sql-tabs';
import { storageLib } from './storage-lib';
import { storagePage } from './storage-page';
import { tagsCard } from './tags-card';
import { templatesPage } from './templates-page';
import { timeline } from './timeline';
import { tokensCard } from './tokens-card';
import { transferCard } from './transfer-card';
import { uiLib } from './ui-lib';
import { updateAssistant } from './update-assistant';
import { updatesCard } from './updates-card';
import { updatesLib } from './updates-lib';
import { worldsTab } from './worlds-tab';

const AREAS = [fileCopies, logShare, passkeys, permissions, roles, scheduleSteps, addressCard, adminsPage, alertEvents, alertsLib, alertsPage, apiLib, auditLib, auditPage, backups, bulk, bulkSendDialog, cloneDialog, codeEditor, configTab, consoleTab, databasesLib, dbCommon, dbConn, dbPages, destinations, detectedPorts, deviceLib, diskCard, environmentCard, filesLib, filesTab, healthCard, healthPage, icons, identityCard, importDialog, installApp, installCard, ipPolicy, javaLib, javaPage, memorySettings, modpackCard, monitoringTab, networkTab, networksPage, newServer, nodeCard, nodeChart, nodesPage, notifUi, notificationsPage, palette, performanceCard, playersTab, pluginConfig, pluginDetect, pluginProfiles, pluginsLib, pluginsTab, properties, redisTabs, serverGrid, serverPage, serverTab, serverView, serversLib, settingsPage, sftpCard, shellLib, shellTab, shortcuts, sqlTabs, storageLib, storagePage, tagsCard, templatesPage, timeline, tokensCard, transferCard, uiLib, updateAssistant, updatesCard, updatesLib, worldsTab];

/** All English area texts, typed key by key (this is what makes a key a MessageKey). */
export const AREA_EN = {
  ...logShare.en,
  ...passkeys.en,
  ...permissions.en,
  ...roles.en,
  ...scheduleSteps.en,
  ...addressCard.en,
  ...adminsPage.en,
  ...alertEvents.en,
  ...alertsLib.en,
  ...alertsPage.en,
  ...apiLib.en,
  ...auditLib.en,
  ...auditPage.en,
  ...backups.en,
  ...bulk.en,
  ...bulkSendDialog.en,
  ...cloneDialog.en,
  ...codeEditor.en,
  ...configTab.en,
  ...consoleTab.en,
  ...databasesLib.en,
  ...dbCommon.en,
  ...dbConn.en,
  ...dbPages.en,
  ...destinations.en,
  ...detectedPorts.en,
  ...deviceLib.en,
  ...diskCard.en,
  ...environmentCard.en,
  ...filesLib.en,
  ...fileCopies.en,
  ...filesTab.en,
  ...healthCard.en,
  ...healthPage.en,
  ...icons.en,
  ...identityCard.en,
  ...importDialog.en,
  ...installApp.en,
  ...installCard.en,
  ...ipPolicy.en,
  ...javaLib.en,
  ...javaPage.en,
  ...memorySettings.en,
  ...modpackCard.en,
  ...monitoringTab.en,
  ...networkTab.en,
  ...networksPage.en,
  ...newServer.en,
  ...nodeCard.en,
  ...nodeChart.en,
  ...nodesPage.en,
  ...notifUi.en,
  ...notificationsPage.en,
  ...palette.en,
  ...performanceCard.en,
  ...playersTab.en,
  ...pluginConfig.en,
  ...pluginDetect.en,
  ...pluginProfiles.en,
  ...pluginsLib.en,
  ...pluginsTab.en,
  ...properties.en,
  ...redisTabs.en,
  ...serverGrid.en,
  ...serverPage.en,
  ...serverTab.en,
  ...serverView.en,
  ...serversLib.en,
  ...settingsPage.en,
  ...sftpCard.en,
  ...shellLib.en,
  ...shellTab.en,
  ...shortcuts.en,
  ...sqlTabs.en,
  ...storageLib.en,
  ...storagePage.en,
  ...tagsCard.en,
  ...templatesPage.en,
  ...timeline.en,
  ...tokensCard.en,
  ...transferCard.en,
  ...uiLib.en,
  ...updateAssistant.en,
  ...updatesCard.en,
  ...updatesLib.en,
  ...worldsTab.en,
};

/** Every area text of one language. */
export const areaCatalog = (l: Lang): Record<string, string> => Object.assign({}, ...AREAS.map((a) => a[l]));
