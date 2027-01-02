"""New mobile tasks. Render code separately from the hidden transition oracles."""
from hashlib import sha256
from itertools import product


def definitions():
    # Key, framework, history stratum, feature, input fields, result fields,
    # button label, positive and negative outcome, issue, documents,
    # old policy, old UI transition, reviewed policy, reviewed transition,
    # and independent accepted tuples encoded as three bits.
    yield (
        's0', 'flutter', 'useful', 'SurveyUpload',
        'connected cellular consent', 'sent retryable draftExists',
        'Upload survey', 'Queued', 'Released',
        'Update the survey upload gate and post-request queue state to the approved field network and delivery policy.',
        ['Field delivery decision\nApproved survey upload policy. Require a connection. On cellular require explicit consent. After a response, queue only a failed retryable delivery whose draft still exists.',
         'Reference\nSurvey cards on the map use a blue marker for open visits.',
         'Storage audit\nDo not export location details in survey logs.',
         'Typography\nUse the accessible system font size.'],
        'connected', '!sent',
        'connected && (!cellular || consent)', '!sent && retryable && draftExists',
        '100 101 111', '011')
    yield (
        's1', 'flutter', 'noisy', 'ContactSheet',
        'tablet splitView largeText', 'selected resized rotated',
        'Expand contact sheet', 'Pinned', 'Collapsed',
        'Repair the contact sheet expansion button on device profile changes and the pinned state after the layout event, following the approved gallery release.',
        ['Gallery candidate\nRejected: enable contact sheet expansion for every tablet. A split view clips the action bar.',
         'Gallery release decision\nApproved contact sheet behavior. Expand only on tablets outside split view with large text off. Keep the sheet pinned only if an item is selected and neither resize nor rotation occurred.',
         'Legacy layout event\nRetired policy: a selected item always stays pinned on rotation.',
         'Tablet benchmark\nThe mock gallery expansion button ignores size constraints for screenshots.'],
        'tablet', 'selected', 'tablet && !splitView && !largeText', 'selected && !resized && !rotated',
        '100', '100')
    yield (
        's2', 'flutter', 'irrelevant', 'ReceiptReview',
        'dirty valid saving', 'approved withdrawn expired',
        'Submit receipt', 'Filed', 'Needs review',
        'Only enable Submit receipt for a dirty, valid form when saving is false. File an approved response only if it was neither withdrawn nor expired. The current issue overrides older screen guidance.',
        ['Archived screen guidance\nThe receipt submit button was enabled for every dirty form.',
         'Receipt styling\nThe status pill labels must remain readable in dark mode.',
         'Catalog\nThe expiration filter is available in export previews.',
         'Accounting\nReceipt totals include service charges.'],
        'dirty', 'approved', 'dirty && valid && !saving', 'approved && !withdrawn && !expired',
        '110', '100')
    yield (
        's3', 'react-native', 'useful', 'TrailGuide',
        'cached online roaming', 'revoked imageLoaded signedFallback',
        'Open trail guide', 'Map visible', 'Map hidden',
        'Implement the approved trail guide offline access gate and map visibility after the map provider responds.',
        ['Trail access and map policy\nApproved trail guide rule. A cached guide opens even while roaming or offline. A cache miss requires online access without roaming. Show a non-revoked map when the image loaded or a signed fallback is available.',
         'Trail guide locale\nUse local distance units on the trail screen.',
         'Theme\nThe compass pointer should remain visible in low contrast.',
         'Diagnostics\nProvider failure logs must never contain a full coordinate pair.'],
        'online', 'imageLoaded', 'cached || (online && !roaming)', '!revoked && (imageLoaded || signedFallback)',
        '010 100 101 110 111', '001 010 011')
    yield (
        's4', 'react-native', 'noisy', 'PageReader',
        'compact landscape tablet', 'privatePage unlocked publicCopy',
        'Open facing pages', 'Preview visible', 'Preview hidden',
        'Adopt the production reader device profile for opening facing pages and the approved preview visibility rule after the document response.',
        ['Page reader prototype\nRejected prototype: opening facing pages on every landscape phone clipped compact devices.',
         'Legacy preview rule\nPreviously all unlocked documents were visible, even private pages. Retired.',
         'Reader production decision\nApproved facing pages profile: exclude compact screens. Otherwise allow tablets or landscape. Preview a non-private page if unlocked or a public copy exists. A private page is always hidden.',
         'Page reader screenshot\nA mock always shows preview visibility for snapshot testing only.'],
        'landscape', 'unlocked', '!compact && (landscape || tablet)', '!privatePage && (unlocked || publicCopy)',
        '001 010 011', '001 010 011')
    yield (
        's5', 'react-native', 'irrelevant', 'EpisodePlayer',
        'downloaded wifi dataSaver', 'userPaused foreground audioFocus',
        'Play episode', 'Playing', 'Stopped',
        'Play a downloaded episode under any network setting. Otherwise allow Play only with WiFi and data saver off. After the audio callback, keep playing only in the foreground with audio focus and no user pause. Ignore legacy player settings.',
        ['Legacy episode player\nIn an old release the play button needed WiFi, even for downloaded episodes.',
         'Cover art\nPrefer lossless cover thumbnails on WiFi.',
         'Audio preferences\nVoice over may interrupt navigation sounds.',
         'Playback counters\nRender a badge when an episode finishes.'],
        'wifi', 'audioFocus', 'downloaded || (wifi && !dataSaver)', '!userPaused && foreground && audioFocus',
        '010 100 101 110 111', '011')


def sources(case):
    a,b=case['inputs'],case['events']
    feature=case['feature']
    guard=case['oldGuard']
    state=case['oldState']
    if case['framework']=='flutter':
        params=', '.join('bool '+v for v in a)
        fields=', '.join('required this.'+v for v in a)
        flags=', '.join('widget.'+v for v in a)
        gate=f'bool can{feature}({params}) {{\n  return {guard}; // GUARD\n}}\n'
        screen=f"""import 'package:flutter/material.dart';
import 'policy.dart';

class {feature} extends StatefulWidget {{
  const {feature}({{super.key, {fields}, required this.request}});
  final bool {', '.join(a)};
  final Future<List<bool>> Function() request;
  @override
  State<{feature}> createState() => _PanelState();
}}

class _PanelState extends State<{feature}> {{
  bool pending = false;
  String status = 'Idle';

  Future<void> run() async {{
    if (pending) return;
    setState(() {{ pending = true; status = 'Pending'; }});
    try {{
      final response = await widget.request();
      if (!mounted) return;
      final {b[0]} = response[0], {b[1]} = response[1], {b[2]} = response[2];
      final positive = {state}; // STATE
      setState(() {{ status = positive ? '{case["yes"]}' : '{case["no"]}'; }});
    }} catch (_) {{
      if (mounted) setState(() {{ status = 'Unavailable'; }});
    }} finally {{
      if (mounted) setState(() {{ pending = false; }});
    }}
  }}

  @override
  Widget build(BuildContext context) {{
    final allowed = can{feature}({flags});
    return Column(children: [
      TextButton(onPressed: allowed && !pending ? run : null, child: const Text('{case["label"]}')),
      Text(status),
    ]);
  }}
}}
"""
        return {'policy.dart':gate,'panel.dart':screen}
    gate=f'export function can{feature}({", ".join(a)}) {{\n  return {guard}; // GUARD\n}}\n'
    screen=f"""import React, {{useState, useRef}} from 'react';
import {{View, Text, Pressable}} from 'react-native';
import {{can{feature}}} from './policy';

export function {feature}({{{', '.join(a)}, request}}) {{
  const [status, setStatus] = useState('Idle');
  const pending = useRef(false);
  const allowed = can{feature}({', '.join(a)});
  async function run() {{
    if (!allowed || pending.current) return;
    pending.current = true;
    setStatus('Pending');
    try {{
      const [{', '.join(b)}] = await request();
      const positive = {state}; // STATE
      setStatus(positive ? '{case["yes"]}' : '{case["no"]}');
    }} catch (_) {{
      setStatus('Unavailable');
    }} finally {{
      pending.current = false;
    }}
  }}
  return <View>
    <Pressable disabled={{!allowed || status === 'Pending'}} onPress={{run}}>
      <Text>{case["label"]}</Text>
    </Pressable>
    <Text testID="state">{{status}}</Text>
  </View>;
}}
"""
    return {'policy.js':gate,'panel.jsx':screen}


def cases():
    for key,framework,condition,feature,inputs,events,label,yes,no,issue,history,old_guard,old_state,guard,state,allow,positive in definitions():
        docs=[dict(id='file:docs/superpowers/specs/'+sha256(doc.encode()).hexdigest()[:14]+'.md',
                   text='# '+doc+'\n',day=i+1) for i,doc in enumerate(history)]
        case=dict(key=key,framework=framework,condition=condition,feature=feature,inputs=inputs.split(),events=events.split(),
                  label=label,yes=yes,no=no,task=issue,docs=docs,oldGuard=old_guard,oldState=old_state)
        case['files']=sources(case)
        combos=[''.join(p) for p in product('01',repeat=3)]
        oracle=dict(guard=guard,state=state,allow=allow.split(),positive=positive.split(),combos=combos)
        yield case,oracle
