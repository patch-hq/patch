/** Whether the person said something: a promise while a sound was taken for speech and its words are not in. */
export type Said = boolean | Promise<boolean>;

export function either(a: Said, b: Said): Said {
  if (typeof a === 'boolean') return a || b;
  if (typeof b === 'boolean') return b || a;
  return a.then((said) => said || b);
}

/**
 * Whose the voice's reply is (spec/07 § The voice agent and the chat's agent). It is the person's only when words
 * of theirs came since the last reply began. A reply to a text Patch gave the voice, to noise or to nothing is
 * nobody's. An engine says what it heard; everything else is here.
 */
export class WhoseReply {
  private spoke: Said = false;
  private begun = false;
  private persons: Said = false;
  /** It called a tool and has said nothing since. */
  private called = false;

  /** The person spoke, or may have: what follows is a new reply. */
  heard(words: Said = true): void {
    this.spoke = either(this.spoke, words);
    this.begun = this.called = false;
  }

  /** The voice is replying, if it was not already. Whether the reply is the person's. */
  began(): Said {
    this.called = false;
    if (!this.begun) {
      this.begun = true;
      this.persons = this.spoke;
      this.spoke = false;
    }
    return this.persons;
  }

  /** The reply called a tool. Whether it is the person's. */
  calledTool(): Said {
    this.began();
    this.called = true;
    return this.persons;
  }

  /** The voice has a tool's answer. With the reply that called it over, the next is whoever's that one was. */
  answered(persons: Said): void {
    if (!this.begun) this.spoke = either(this.spoke, persons);
  }

  /** The reply is over. What the voice makes of a tool's answer comes after it, and is whoever's the call was. */
  ended(): void {
    if (this.called) this.spoke = either(this.spoke, this.persons);
    this.begun = this.called = false;
  }
}
