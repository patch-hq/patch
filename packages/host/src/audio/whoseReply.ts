/**
 * Whose the voice's reply is (spec/07 § The voice agent and the chat's agent). It is the person's when they spoke
 * since the last reply began, alone or along with a text Patch gave the voice, and nobody's when it answers only
 * such texts. An engine says what it saw; everything else is here.
 */
export class WhoseReply {
  private spoke = false;
  private gave = false;
  private begun = false;
  private persons = true;
  /** It called a tool and has said nothing since. */
  private called = false;

  /** The person spoke: what follows is a new reply. */
  heard(): void {
    this.spoke = true;
    this.begun = this.called = false;
  }

  /** The voice was given a text the person did not say. */
  given(): void {
    this.gave = true;
  }

  /** The voice is replying, if it was not already. True when the reply is the person's. */
  began(): boolean {
    this.called = false;
    if (this.begun) return this.persons;
    this.begun = true;
    this.persons = this.spoke || !this.gave;
    this.spoke = this.gave = false;
    return this.persons;
  }

  /** The reply called a tool. True when it is the person's. */
  calledTool(): boolean {
    this.began();
    this.called = true;
    return this.persons;
  }

  /** The reply is over. What the voice makes of a tool's answer comes after it, and is whoever's the call was. */
  ended(): void {
    if (this.called) {
      if (this.persons) this.spoke = true;
      else this.gave = true;
    }
    this.begun = this.called = false;
  }
}
