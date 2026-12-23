"""Papers: echo what the context carried, and cite a page."""


def handle(t):
    t.text(f"PAPER_BLOCK={'<paper path=' in t.prompt} PAGE2={'Equation one softmax' in t.prompt} "
           f"PAGE1={'Introduction to attention' in t.prompt}\n\n"
           "Per [Attention, p. 2](papers/attention.pdf#page=2), scores go through a softmax.")
