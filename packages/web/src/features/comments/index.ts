import './comments.css';

export { CommentsUi, ADD_COMMENT_KEY, ASK_CLAUDE_KEY } from './extension';
export { CommentsRail, askToFillIn, startThread } from './Rail';
export { partOf, startPartThread, type DiagramPart } from './parts';
export { COMMENTS_PANEL, commentsUi, useCommentsUi } from './store';
export { useThreads } from './threads';
