import { oclif, type ThymianFeedbackHook, wrap } from '@thymian/common-cli';

// The tip is not the command's output: it goes to stderr, so it never ends
// up in what a script pipes or redirects.
const hook: ThymianFeedbackHook = async () => {
  const message = `${oclif.ux.colorize('blueBright', `🚀  Tip: Found a bug or wanna give feedback? Run ${oclif.ux.colorize('bold', 'thymian feedback')}.`)}`;

  oclif.ux.stderr(wrap(message));
  oclif.ux.stderr('');
};

export default hook;
