import assert from 'node:assert/strict';
import test from 'node:test';
import {resultExplanation} from '../src/features/health/presentation.ts';

test('explanations follow recorded results, distinguishing recorded broken from unresolved 404 and 410',()=>{
  for(const code of [404,410]){
    assert.match(resultExplanation('unconfirmed',code),/未確定/);
    assert.match(resultExplanation('broken',code),/続いた結果/);
  }
  for(const code of [401,403]){
    assert.match(resultExplanation('unconfirmed',code),/閲覧が制限.*リンク切れとは判断してい/);
    // The result, not its displayed HTTP code, remains authoritative.
    assert.match(resultExplanation('broken',code),/リンク切れと判定/);
  }
});

test('unobserved, timeout, throttled, ambiguous or failed response is never described as established broken',()=>{
  for(const [status,code,expected] of [
    ['unchecked',null,/まだありません/],['timeout',null,/制限時間/],
    ['timeout',408,/制限時間/],['unconfirmed',null,/コードを記録できていません/],
    ['unconfirmed',429,/アクセス制限/],['unconfirmed',503,/エラー応答/],
    ['unconfirmed',200,/判断できていません/],['healthy',200,/確認時点/],
  ]) {
    const message=resultExplanation(status,code);
    assert.match(message,expected);
    assert.doesNotMatch(message,/リンク切れと判定されています|自動停止しました/);
  }
});
