import test from 'node:test';
import assert from 'node:assert/strict';
import {
  delegationAnchor,
  delegationFoldedLabel,
  delegationModalMessageKind,
  delegationTitle,
  isDelegationMessage,
  isSelfExecutionDelegation,
} from './src/shared/delegation.ts';

test('completed handoff follows the answer in its own turn; running stays at the request', () => {
  const messages = [{role:'user'}, {role:'assistant'}, {role:'assistant'}, {role:'user'}, {role:'assistant'}];
  assert.equal(delegationAnchor({messageIndex:0,status:'running'}, messages), 0);
  assert.equal(delegationAnchor({messageIndex:0,status:'completed'}, messages), 2);
  assert.equal(delegationAnchor({messageIndex:-1,status:'completed'}, messages), -1);
});
test('completed handoff stays with its own stage', () => {
  const messages = [
    { role: 'user' },
    { role: 'assistant' },
    { role: 'assistant', kind: 'progress' },
    { role: 'assistant' },
  ];
  assert.equal(delegationAnchor({ messageIndex: 0, status: 'completed' }, messages), 1);
  assert.equal(delegationAnchor({ messageIndex: 2, status: 'completed' }, messages), 3);
});
test('internal handoff is hidden in normal chat but explicit delegation can be identified', () => {
  assert.equal(isDelegationMessage({role:'user'}, {source:'delegation',parent:{}}, 0), true);
  assert.equal(isDelegationMessage({role:'user'}, {source:'mobile'}, 0), false);
  assert.equal(isDelegationMessage({role:'user',kind:'delegation'}, {source:'mobile'}, 2), true);
  assert.equal(delegationTitle(undefined), '处理协作任务');
});
test('self-execution and long-work records suppress cross-agent peer/arrow framing', () => {
  const selfLongWork = {
    fromAgentId: 'mgr',
    toAgentId: 'mgr',
    messageCount: 3,
    longWork: { id: 'lw1', state: 'completed', resultInChat: true },
  };
  assert.equal(isSelfExecutionDelegation(selfLongWork), true);
  assert.deepEqual(delegationFoldedLabel(selfLongWork, 'mgr'), {
    text: '已交付 · 查看执行记录',
    showPeer: false,
  });
  assert.equal(delegationModalMessageKind('user', selfLongWork), 'task');
  assert.equal(delegationModalMessageKind('assistant', selfLongWork), 'to');

  const selfPlain = { fromAgentId: 'a', toAgentId: 'a', messageCount: 2 };
  assert.equal(isSelfExecutionDelegation(selfPlain), true);
  assert.deepEqual(delegationFoldedLabel(selfPlain, 'a'), {
    text: '后台执行记录 · 2 条',
    showPeer: false,
  });

  const peerDelegation = { fromAgentId: 'mgr', toAgentId: 'folder', messageCount: 4 };
  assert.equal(isSelfExecutionDelegation(peerDelegation), false);
  assert.deepEqual(delegationFoldedLabel(peerDelegation, 'mgr'), {
    text: '4 条消息来自：',
    showPeer: true,
  });
  assert.deepEqual(delegationFoldedLabel(peerDelegation, 'folder'), {
    text: '4 条消息往来：',
    showPeer: true,
  });
  assert.equal(delegationModalMessageKind('user', peerDelegation), 'from');
  assert.equal(delegationModalMessageKind('system', peerDelegation), 'system');
});
