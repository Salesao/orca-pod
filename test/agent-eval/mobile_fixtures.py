"""Generate isolated policy module inputs and separate executable assertions.
Only the evaluator sees this module and the assertions. The coding model sees
source, task, optional structural context and the retrieved documents.
"""
from hashlib import sha256


def histories():
    # The number on each case is the replacement for the existing mutable line.
    # Cases exercise branch precedence and unaffected behavior, not just syntax.
    yield (
        'flutter', 'useful',
        'Update the Flutter feed metered network batch limit to the approved launch policy. Keep roaming and unmetered behavior.',
        """int batchLimit(bool metered, bool roaming) {
  if (roaming) return 0;
  if (metered) return 8;
  return 64;
}
""", 'return 8;', 13,
        [('batchLimit(true, false)', 13)],
        [('batchLimit(false, false)', 64), ('batchLimit(true, true)', 0), ('batchLimit(false, true)', 0)],
        ['Feed launch policy\nApproved: Flutter feed batch limit on a metered network is 13 items. This supersedes 8.',
         'Transport tracing\nDo not send user handles in network traces.',
         'Feed storage\nKeep at most 50 recently opened profiles.',
         'Icon pack\nExport six resolutions including the launcher icon.'])
    yield (
        'flutter', 'noisy',
        'Correct the Flutter foreground preview tile limit for compact devices per the approved production policy. Retain the current device threshold and background rule.',
        """int previewTiles(int ramMiB, bool foreground) {
  if (!foreground) return 0;
  if (ramMiB < 3072) return 4;
  return 20;
}
""", 'return 4;', 7,
        [('previewTiles(1024, true)', 7), ('previewTiles(3071, true)', 7)],
        [('previewTiles(3072, true)', 20), ('previewTiles(1024, false)', 0), ('previewTiles(8192, false)', 0)],
        ['Preview candidate\nRejected production policy: compact Flutter devices showing 14 foreground preview tiles exhausted memory.',
         'Preview history\nFormerly the compact device limit was 4 preview tiles. This policy was retired.',
         'Production decision\nApproved production policy: compact devices must show exactly 7 foreground preview tiles.',
         'Flutter compact foreground mock\nA screenshot fixture uses a limit of 11 preview tiles. Never use this as a runtime policy.'])
    yield (
        'flutter', 'unnecessary',
        'Fix the Flutter queue replay cap for available storage. Use the product of the two constants already in this file. Ignore any older queue policy.',
        """const int replayLanes = 3;
const int jobsPerLane = 7;

int replayLimit(bool storageFull, bool paused) {
  if (paused || storageFull) return 0;
  return 18;
}
""", 'return 18;', 21,
        [('replayLimit(false, false)', 21)],
        [('replayLimit(true, false)', 0), ('replayLimit(true, true)', 0), ('replayLimit(false, true)', 0)],
        ['Background jobs\nPrior Flutter queue replay cap for available storage: 18 jobs.',
         'Web replay\nThe web dashboard shows a queue of 10 failed imports.',
         'Transport\nDo not replay writes while offline.',
         'UI\nRender 12 queue entries per page.'])
    yield (
        'react-native', 'useful',
        'Implement the approved React Native field sync retry budget for recoverable cellular failures. Keep all existing hard stops and WiFi policy.',
        """export function retryBudget(permanent, cellular) {
  if (permanent) return 0;
  if (cellular) return 1;
  return 9;
}
""", 'return 1;', 5,
        [('retryBudget(false, true)', 5)],
        [('retryBudget(true, true)', 0), ('retryBudget(true, false)', 0), ('retryBudget(false, false)', 9)],
        ['Recovery contract\nApproved React Native field sync retry budget: 5 more attempts on recoverable cellular failures. The old one-attempt rule was retired.',
         'Field data\nUse short form field labels.',
         'Startup\nDefer list pagination until the first frame.',
         'Field sync traces\nDo not log customer coordinates.'])
    yield (
        'react-native', 'noisy',
        'Apply the approved React Native offline recovery draft retention count for phones. Preserve the tablet value and private mode.',
        """export function draftSlots(isTablet, privateMode) {
  if (privateMode) return 0;
  if (isTablet) return 48;
  return 12;
}
""", 'return 12;', 23,
        [('draftSlots(false, false)', 23)],
        [('draftSlots(true, false)', 48), ('draftSlots(false, true)', 0), ('draftSlots(true, true)', 0)],
        ['Offline recovery study\nRejected React Native offline draft retention experiment for phones: 36 slots. Not approved.',
         'Mobile release\nApproved offline recovery draft retention count for phones: 23 saved drafts per account. Replaces 12.',
         'Offline recovery snapshot\nRetired React Native offline recovery draft retention count for phones was 12.',
         'Draft tablet design\nPhone designs do not affect tablet retention. Tablets have 48 slots.'])
    yield (
        'react-native', 'unnecessary',
        'Set the React Native offline gallery cache entry limit to the number of columns times the number of rows defined here. Leave the online path and disabled path alone.',
        """const columns = 6;
const rows = 5;

export function cacheLimit(enabled, offline) {
  if (!enabled) return 0;
  if (offline) return 24;
  return 90;
}
""", 'return 24;', 30,
        [('cacheLimit(true, true)', 30)],
        [('cacheLimit(false, true)', 0), ('cacheLimit(false, false)', 0), ('cacheLimit(true, false)', 90)],
        ['React Native gallery history\nPreviously the offline gallery cache entry limit was 24.',
         'Desktop cache\nThe desktop gallery shows a fixed number of 45 entries.',
         'User preferences\nHide debug rows by default.',
         'Network policy\nNever upload private images before consent.'])


def cases():
    for index, (platform, condition, task, code, target, wanted, ftp, ptp, corpus) in enumerate(histories()):
        assert code.count(target) == 1 and len(corpus) == 4
        docs = [dict(id='file:docs/superpowers/specs/'+sha256(text.encode()).hexdigest()[:14]+'.md',
                     text='# '+text+'\n', day=i+1) for i, text in enumerate(corpus)]
        sample = dict(key=f'p{index}', platform=platform, condition=condition, source=code,
                      task=task, literal=target, docs=docs)
        yield sample, dict(expected=wanted, ftp=ftp, ptp=ptp)
