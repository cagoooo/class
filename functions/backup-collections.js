'use strict';

/**
 * 每日備份要匯出哪些「集合名稱」（Firestore 匯出是看名稱，任何層級同名的都會匯出）。
 *
 * 2026-12-10 起不再用「全部匯出」：使用紀錄占匯出文件數的三分之二，每份都收一次讀取費。
 * ⚠️ 沒列在這裡的子集合不會被備份。班級小管家或剛好學新增任何集合名稱時，要加進 BACKUP_COLLECTIONS
 *    （scripts/test-backup-collections.cjs 會檢查）。最上層的新集合不用手動加，執行時會自動納入。
 */
const BACKUP_COLLECTIONS = Object.freeze([
  // 班級小管家：users/{uid}/…
  'users', 'classes', 'students', 'pointsHistory', 'lotteryHistory', 'groups', 'examData',
  'homeworks', 'homeworkChecks', 'notebooks', 'classAnnouncements', 'appSettings', 'meta', '_meta',
  'syncSnapshots', 'parts', 'archives', 'petShares', '_systemStatus',
  // 剛好學：artifacts/…、teachers/…
  'artifacts', 'public', 'classrooms', 'classroomClaims', 'invite', 'members', 'sharedBanks',
  'settings', 'attendance', 'errors', 'historicalQuizzes', 'peerReviewVotes', 'photoWall', 'presence',
  'quickPoll', 'quickPollVotes', 'studentResponses', 'teamScores', 'waitingGameScores',
  'teachers', 'private', 'questionBanks', 'rateLimits', 'aiRateLimits',
]);

// 刻意不備份：使用紀錄與防洗版計數，不含老師的班級資料。
const NOT_BACKED_UP = Object.freeze(['_usageEvents', '_usageRateLimits']);

/** 清單加上目前實際存在的最上層集合（扣掉不備份的）。 */
function backupCollectionIds(rootIds = []) {
  const ids = new Set(BACKUP_COLLECTIONS);
  for (const id of rootIds) if (!NOT_BACKED_UP.includes(id)) ids.add(id);
  return [...ids];
}

module.exports = { BACKUP_COLLECTIONS, NOT_BACKED_UP, backupCollectionIds };
