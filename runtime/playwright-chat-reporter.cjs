class PlaywrightChatReporter {
  emits() {}

  printsToStdio() {
    return false;
  }

  onBegin(_config, suite) {
    this._emit('run-begin', { total: suite.allTests().length });
  }

  onTestBegin(test) {
    this._emit('test-begin', {
      title: test.titlePath().join(' > '),
      repeatEachIndex: test.repeatEachIndex ?? 0,
    });
  }

  onStepBegin(_test, _result, step) {
    if (step.category === 'test.step') {
      this._emit('step-begin', {
        title: step.title,
        testTitle: _test.title,
        repeatEachIndex: _test.repeatEachIndex ?? 0,
      });
    }
  }

  onStepEnd(_test, _result, step) {
    if (step.category === 'test.step') {
      this._emit('step-end', {
        title: step.title,
        testTitle: _test.title,
        repeatEachIndex: _test.repeatEachIndex ?? 0,
        status: step.error ? 'failed' : 'passed',
        durationMs: step.duration,
        error: step.error?.message,
      });
    }
  }

  onTestEnd(test, result) {
    this._emit('test-end', {
      title: test.title,
      repeatEachIndex: test.repeatEachIndex ?? 0,
      status: result.status,
      durationMs: result.duration,
      error: result.error?.message,
    });
  }

  async onEnd(result) {
    this._emit('run-end', { status: result.status });
  }

  _emit(type, payload) {
    process.stdout.write(`PW_EVT:${JSON.stringify({ type, ...payload })}\n`);
  }
}

module.exports = PlaywrightChatReporter;
