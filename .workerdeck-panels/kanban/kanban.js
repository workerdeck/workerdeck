const board = document.getElementById('board')
const filter = document.getElementById('filter')
let adding = false

function update(cards) {
  workerdeck.setState({ ...workerdeck.state, cards })
  render()
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

function card(item) {
  const send = el('button', { title: 'Send to agent', textContent: '➤', onclick: () => workerdeck.compose(`Please work on: ${item.title}`) })
  return el(
    'article',
    { draggable: true, ondragstart: (event) => event.dataTransfer.setData('text/plain', item.id) },
    el('span', { textContent: item.title }),
    send,
  )
}

function draft() {
  const input = el('input', { placeholder: 'New card, Enter to add' })
  input.onkeydown = (event) => {
    if (event.key === 'Escape' || (event.key === 'Enter' && !input.value.trim())) {
      adding = false
      render()
    } else if (event.key === 'Enter') {
      adding = false
      update([...workerdeck.state.cards, { id: crypto.randomUUID(), title: input.value.trim(), column: workerdeck.state.columns[0] }])
    }
  }
  return input
}

function column(name, index) {
  const { cards } = workerdeck.state
  const query = filter.value.toLowerCase()
  const shown = cards.filter((item) => item.column === name && item.title.toLowerCase().includes(query))
  const section = el('section', {}, el('h3', { textContent: `${name} ${shown.length}` }), ...shown.map(card))
  if (adding && index === 0) {
    section.append(draft())
  }
  section.ondragover = (event) => {
    event.preventDefault()
    section.classList.add('over')
  }
  section.ondragleave = () => section.classList.remove('over')
  section.ondrop = (event) => {
    event.preventDefault()
    const id = event.dataTransfer.getData('text/plain')
    update(cards.map((item) => (item.id === id ? { ...item, column: name } : item)))
  }
  return section
}

function render() {
  board.replaceChildren(...workerdeck.state.columns.map(column))
  board.querySelector('input')?.focus()
}

filter.oninput = render
workerdeck.onState((state) => state && render())
workerdeck.onAction((id) => {
  const { cards } = workerdeck.state
  if (id === 'add') {
    adding = true
    render()
  } else if (id === 'filter') {
    filter.hidden = !filter.hidden
    filter.value = ''
    render()
    filter.focus()
  } else if (id === 'refresh') {
    render()
  } else if (id === 'clear-done') {
    update(cards.filter((item) => item.column !== 'Done'))
  } else if (id === 'send-doing') {
    const doing = cards.filter((item) => item.column === 'In Progress').map((item) => `- ${item.title}`)
    workerdeck.compose(`Cards in progress:\n${doing.join('\n')}`)
  }
})
