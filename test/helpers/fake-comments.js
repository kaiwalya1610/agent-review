'use strict';
// The parts of the editor's Comments API that the inline "Why?" block uses.
function fakeComments(target = {}) {
  const fake = target;
  fake.created = [];
  fake.MarkdownString = class { constructor(value = '') { this.value = value; } };
  fake.CommentMode = { Editing: 0, Preview: 1 };
  fake.CommentThreadCollapsibleState = { Collapsed: 0, Expanded: 1 };
  fake.comments = {
    createCommentController: (id, label) => ({
      id, label,
      createCommentThread(uri, range, comments) {
        const t = { uri, range, comments, disposed: false, dispose() { this.disposed = true; } };
        fake.created.push(t);
        return t;
      },
      dispose() { fake.controllerDisposed = true; },
    }),
  };
  return fake;
}

module.exports = { fakeComments };
